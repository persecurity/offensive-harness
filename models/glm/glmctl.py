#!/usr/bin/env python3
"""Vast.ai control for Huihui GLM-5.3 abliterated (GGUF UD-IQ1_S, ~217 GB) on llama.cpp, SSH-only.

Separate from the DeepSeek deployment in ../vast: own instance record (glm/.instance),
own known_hosts and own local ports, so both can run side by side. The SSH, Vast CLI
and keep-alive relay code is imported from ../vast/vastctl.py (unchanged).

llama-server listens on 127.0.0.1:8080 inside the instance. `tunnel` runs ssh -L
localhost:18091 -> instance :8080 plus the relay on localhost:18090; clients use
http://127.0.0.1:18090/v1, model "glm-abliterated", key LLAMA_API_KEY from ../.env.

Usage:
  glmctl.py search [--fast] [--machine-id ID] [--max-price X] [--hours H] [--128k | --ctx N] [--unverified]
                                    matching offers, cheapest estimated session first
  glmctl.py up [OFFER_ID] [--fast] [--machine-id ID] [--max-price X] [--hours H] [--128k | --ctx N] [--unverified]
                                    rent the best offer (or OFFER_ID), falling back down the list
  glmctl.py status                  instance state, download progress, llama-server health
  glmctl.py logs                    start.sh / llama-server log
  glmctl.py tunnel                  open tunnel + relay (foreground; Ctrl+C closes both)
  glmctl.py ssh [COMMAND...]        shell on the instance, or run one command there
  glmctl.py test                    one short completion through the tunnel
  glmctl.py stop | start | destroy  stop keeps the disk (weights), destroy deletes it

Offers are ranked by estimated cost of downloading the ~217 GB plus H hours of use
(default 2): $/h * (download_hours + H) + per-GB transfer fee * 217. Hosts with slow
links lose even when their hourly price is lower.
--fast prioritizes download time, requires <=4 GPUs, >=380 GB VRAM, >=480 GB RAM,
>=4 Gb/s network and >=3 GB/s advertised disk, defaults to a $10/h cap including
260 GB storage, and gates the model download on the disk/network preflight.
"""
import argparse
import base64
import json
import os
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "vast"))
import vastctl as v  # noqa: E402  shared helpers; its main() is not run

# Rebind the module globals the shared helpers read at call time.
v.STATE = HERE / ".instance"
v.KNOWN_HOSTS = HERE / "known_hosts"
v.LOCAL_PORT = int(os.environ.get("GLM_LOCAL_PORT", "18090"))
v.TUNNEL_PORT = v.LOCAL_PORT + 1
# Some hosts advertise direct ports that refuse connections; Vast's proxy works.
# Keep an explicit caller override, and scope this default to the GLM controller.
os.environ.setdefault("VAST_SSH_TRANSPORT", "proxy")

IMAGE = "ghcr.io/ggml-org/llama.cpp:server-cuda-b11960"  # 2026-10-28, has glm-dsa, CUDA 12.8
REPO = "huihui-ai/Huihui-GLM-5.3-abliterated-GGUF"
REVISION = "d91866dea60cef8f1ecbf14619c6b28b965f6cbb"
MODEL = "glm-abliterated"
WEIGHTS_GB = 217
DISK_GB = 260  # weights + headroom
# KV cache: MLA latent (~90 KB/token) + DSA indexer keys (<=20 KB/token), budgeted at
# 110 KB/token: ~14 GB at 131K, ~115 GB at 1M. VRAM needed ~= 217 GB weights + KV +
# ~3 GB compute buffer per GPU. Default is the full 1M context; --ctx N lowers it.
CTX_1M = 1048576
CTX_SIZE = CTX_1M
CTX_128K = 131072
ALLOWED = ("RTX PRO 6000", "RTX PRO 5000", "RTX 5090", "RTX 6000Ada", "L40S",
           "A100", "H100", "H200", "B200")
QUERY = ("num_gpus<=8 cpu_ram>=96 disk_space>=260 "
         "reliability>=0.98 cuda_max_good>=12.8 rentable=true rented=false")
FAST_QUERY = ("num_gpus<=4 cpu_ram>=480 disk_space>=260 "
              "reliability>=0.98 cuda_max_good>=12.8 rentable=true rented=false "
              "inet_down>=4000 disk_bw>=3000")
FAST_MAX_PRICE = 10.0


def vram_needed_gb(ctx, gpus=8):
    return WEIGHTS_GB + ctx * 110e3 / 1e9 + 3 * gpus
ONSTART = ('echo "$START_B64" | base64 -d > /root/start.sh; '
           'nohup bash /root/start.sh > /root/glm.log 2>&1 &')
FAST_ONSTART = ('echo "$START_B64" | base64 -d > /root/start.sh; '
                'echo "$PREFLIGHT_B64" | base64 -d > /root/preflight.sh; '
                "nohup bash -c 'bash /root/preflight.sh && exec bash /root/start.sh' "
                '> /root/glm.log 2>&1 &')


def download_hours(o):
    """Lower bound for pulling the weights at the host's advertised link speed."""
    return WEIGHTS_GB * 8000 / max(o.get("inet_down") or 1, 1) / 3600


def transfer_usd(o):
    return (o.get("inet_down_cost") or 0) * WEIGHTS_GB


def session_usd(o, hours):
    return o["dph_total"] * (download_hours(o) + hours) + transfer_usd(o)


def offers(max_price=None, hours=2.0, unverified=False, ctx=CTX_SIZE, fast=False,
           machine_id=None):
    if fast and max_price is None:
        max_price = FAST_MAX_PRICE
    floor = max(vram_needed_gb(ctx, 1), 380 if fast else 0)
    query = f"{FAST_QUERY if fast else QUERY} gpu_total_ram>={floor:.0f}"
    if machine_id is not None:
        query += f" machine_id={machine_id}"
    query += "" if unverified else " verified=true"
    rows = v.vast("search", "offers", query, "--storage", str(DISK_GB), "-o", "dph_total")
    rows = [o for o in rows if any(a in o["gpu_name"] for a in ALLOWED)
            and o["gpu_total_ram"] / 1000 >= vram_needed_gb(ctx, o["num_gpus"])]
    if machine_id is not None:
        rows = [o for o in rows if o.get("machine_id") == machine_id]
    if fast:
        rows = [o for o in rows if o["num_gpus"] <= 4 and o["gpu_total_ram"] >= 380000
                and (o.get("cpu_ram") or 0) >= 480000
                and (o.get("inet_down") or 0) >= 4000
                and (o.get("disk_bw") or 0) >= 3000]
    if max_price is not None:
        rows = [o for o in rows if o["dph_total"] <= max_price]
    for o in rows:
        o["_session"] = session_usd(o, hours)
    if fast:
        rows.sort(key=lambda o: (download_hours(o), -(o.get("disk_bw") or 0), o["_session"]))
    else:
        rows.sort(key=lambda o: o["_session"])
    return rows


def show_offers(rows, hours, n=15):
    print(f"{'offer':>10} {'machine':>8} {'gpu':24}{'VRAM':>6}{'$/h':>7}{'rel':>7}{'net':>7}"
          f"{'diskMB/s':>9}{'dl min':>7}{'dl$':>7}"
          f"{'disk$/d':>8}{f'~{hours:g}h $':>9}  location")
    for o in rows[:n]:
        disk_day = (o.get("storage_cost") or 0) * DISK_GB / 30
        print(f"{o['id']:>10} {o.get('machine_id', '?'):>8} "
              f"{str(o['num_gpus']) + 'x ' + o['gpu_name']:24}"
              f"{o['gpu_total_ram'] / 1000:>6.0f}{o['dph_total']:>7.2f}"
              f"{o.get('reliability2', o.get('reliability', 0)):>7.3f}{o.get('inet_down', 0):>7.0f}"
              f"{o.get('disk_bw', 0):>9.0f}"
              f"{download_hours(o) * 60:>7.0f}{transfer_usd(o):>7.2f}{disk_day:>8.2f}"
              f"{o['_session']:>9.0f}  {o.get('geolocation')}")


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "ssh":
        info = v.vast("show", "instance", v.instance_id())
        target = v.ssh_target(info) or sys.exit("SSH not ready yet")
        os.execvp("ssh", v.ssh_base(target) + sys.argv[2:])
    p = argparse.ArgumentParser(usage=__doc__)
    p.add_argument("cmd", choices=["search", "up", "status", "logs", "tunnel", "test",
                                   "stop", "start", "destroy"])
    p.add_argument("offer", nargs="?")
    p.add_argument("--max-price", type=float)
    p.add_argument("--fast", action="store_true",
                   help="fast host profile, default $10/h cap including disk, mandatory preflight")
    p.add_argument("--machine-id", type=int, help="restrict to a previously tested physical machine")
    p.add_argument("--hours", type=float, default=2.0,
                   help="planned hours of use, for ranking offers (default 2)")
    ctx = p.add_mutually_exclusive_group()
    ctx.add_argument("--ctx", type=int, default=CTX_SIZE,
                     help=f"context size; sets the VRAM floor (default {CTX_SIZE})")
    ctx.add_argument("--1m", dest="ctx", action="store_const", const=CTX_1M,
                     help=f"full {CTX_1M} context (the default; needs ~350 GB VRAM)")
    ctx.add_argument("--128k", dest="ctx", action="store_const", const=CTX_128K,
                     help=f"cheaper {CTX_128K} context (~245 GB VRAM)")
    p.add_argument("--unverified", action="store_true", help="include unverified hosts")
    a = p.parse_args()
    if a.fast and a.max_price is None:
        a.max_price = FAST_MAX_PRICE

    if a.cmd == "search":
        show_offers(offers(a.max_price, a.hours, a.unverified, a.ctx,
                           a.fast, a.machine_id), a.hours)
        return
    if a.cmd == "up":
        if v.STATE.exists():
            sys.exit(f"Instance {v.STATE.read_text().strip()} already recorded; use status/start. "
                     "'up' creates a new rental.")
        rows = offers(a.max_price, a.hours, a.unverified, a.ctx, a.fast, a.machine_id)
        if a.offer:
            rows = [o for o in rows if str(o["id"]) == a.offer]
        if not rows:
            sys.exit("No matching offers; retry later or explicitly adjust the filters/budget")
        key = v.ensure_llama_key(v.env())
        script = base64.b64encode((HERE / "start.sh").read_bytes()).decode()
        env_opts = (f"-e LLAMA_API_KEY={key} -e MODEL_REPO={REPO} -e MODEL_REVISION={REVISION} "
                    f"-e CTX_SIZE={a.ctx} -e LLAMA_HOST=127.0.0.1 -e START_B64={script}")
        onstart = ONSTART
        if a.fast:
            preflight = base64.b64encode((HERE / "preflight.sh").read_bytes()).decode()
            env_opts += f" -e PREFLIGHT_B64={preflight}"
            onstart = FAST_ONSTART
        for o in rows:
            print("Trying:")
            show_offers([o], a.hours)
            try:
                res = v.vast("create", "instance", str(o["id"]), "--image", IMAGE,
                             "--disk", str(DISK_GB), "--label", "glm-5.3-abliterated",
                             "--env", env_opts, "--cancel-unavail",
                             "--ssh", "--direct", "--onstart-cmd", onstart, fatal=False)
            except v.VastError as e:
                print(f"  rent failed, next offer: {str(e).splitlines()[-1][:160]}")
                continue
            v.STATE.write_text(str(res["new_contract"]))
            if a.max_price is not None:
                info = v.vast("show", "instance", str(res["new_contract"]))
                actual = info.get("dph_total")
                if not isinstance(actual, (int, float)) or actual > a.max_price:
                    print(v.vast("stop", "instance", str(res["new_contract"]), raw=False))
                    sys.exit(f"Actual price {actual!r} not verified within ${a.max_price:.2f}/h; "
                             "instance stopped and recorded for inspection (disk remains billed)")
            print(f"Created instance {res['new_contract']} at ${o['dph_total']:.2f}/h "
                  f"(link {o.get('inet_down', 0):.0f} Mb/s, ~{download_hours(o) * 60:.0f} min "
                  f"download + sha256 check + model load)")
            if a.fast:
                print("Preflight enabled: disk >=250 MB/s write, >=500 MB/s read; "
                      "Hugging Face >=50 MB/s. See 'logs'; failure blocks the full download.")
            return
        sys.exit("Every matching offer failed to rent; retry later")

    iid = v.instance_id()
    if a.cmd in ("stop", "start"):
        print(v.vast(a.cmd, "instance", iid, raw=False))
        return
    if a.cmd == "destroy":
        print(v.vast("destroy", "instance", iid, "-y", raw=False))
        alive = [i for i in v.vast("show", "instances")
                 if str(i["id"]) == iid and i.get("intended_status") != "destroyed"]
        if alive:
            sys.exit(f"Instance {iid} still listed ({alive[0].get('intended_status')}); state kept")
        v.STATE.unlink()
        return

    info = v.vast("show", "instance", iid)
    if a.cmd == "status":
        print(f"state={info.get('actual_status')} intended={info.get('intended_status')} "
              f"${info.get('dph_total', 0):.2f}/h  gpu={info.get('num_gpus')}x {info.get('gpu_name')}")
        print("host:", info.get("status_msg", "").strip() or "(no message)")
        if info.get("actual_status") == "loading":
            print("stage: Docker image download/setup; model download not confirmed")
            print("daemon logs:", f"vastai logs {iid} --daemon-logs --tail 100")
        target = v.ssh_target(info)
        print("ssh:", " ".join(v.ssh_base(target)) if target else "(not assigned yet)")
        if target:
            r = v.ssh_run(info, "find /workspace/glm -maxdepth 1 -name '*.gguf' "
                                "-type f -printf '%s\\n' 2>/dev/null | "
                                "awk '{n += $1} END {printf \"%.2f GB\\n\", n / 1000000000}'; "
                                "ls /workspace/glm/*.ok 2>/dev/null | wc -l; "
                                "curl -s -o /dev/null -m 3 -w '%{http_code}' "
                                "http://127.0.0.1:8080/health")
            if r.returncode == 255:
                print("SSH unavailable:", r.stderr.strip())
                print("weights: unknown (cannot inspect container)")
                return
            lines = r.stdout.strip().splitlines()
            print(f"weights on disk: {lines[0] if lines else '?'} of ~{WEIGHTS_GB} GB, "
                  f"shards verified: {lines[1] if len(lines) > 1 else '?'}/6")
            print("health:", "200 OK" if lines and lines[-1] == "200" else
                  "not ready (downloading, verifying or loading; see 'logs')")
    elif a.cmd == "logs":
        r = v.ssh_run(info, "tail -n 40 /root/glm.log")
        print(r.stdout or r.stderr)
        if r.returncode == 255:
            print("SSH unavailable; fetching host daemon logs instead:")
            print(v.vast("logs", iid, "--daemon-logs", "--tail", "100", raw=False))
    elif a.cmd == "tunnel":
        target = v.ssh_target(info) or sys.exit("SSH not ready yet")
        base = v.ssh_base(target, alive_interval=10)
        cmd = base[:-1] + ["-N", "-o", "ExitOnForwardFailure=yes",
                                         "-L", f"{v.TUNNEL_PORT}:127.0.0.1:8080",
                                         base[-1]]
        print("Tunnel:", " ".join(cmd))
        v.run_tunnel_with_relay(cmd, reconnect=True)
    elif a.cmd == "test":
        req = urllib.request.Request(
            f"http://127.0.0.1:{v.LOCAL_PORT}/v1/chat/completions",
            headers={"Authorization": f"Bearer {v.env()['LLAMA_API_KEY']}",
                     "Content-Type": "application/json"},
            data=json.dumps({"model": MODEL, "max_tokens": 1024, "reasoning_effort": "low",
                             "messages": [{"role": "user",
                                           "content": "Przywitaj się krótko po polsku."}]}).encode())
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                body = json.load(r)
        except OSError as e:
            sys.exit(f"No answer on localhost:{v.LOCAL_PORT} - is 'glmctl.py tunnel' running? ({e})")
        msg = body["choices"][0]["message"]
        print(msg.get("content"))
        print("finish:", body["choices"][0].get("finish_reason"), " usage:", body.get("usage"))


if __name__ == "__main__":
    main()
