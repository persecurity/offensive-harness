#!/usr/bin/env python3
"""Vast.ai control for the DeepSeek-V4.1-Flash llama-server deployment (SSH-only access).

llama-server listens on 127.0.0.1:8080 inside the instance; nothing is exposed publicly.
`tunnel` runs ssh -L localhost:18081 -> instance 127.0.0.1:8080 plus a local relay on
localhost:18080 (see Relay below); clients use http://127.0.0.1:18080/v1.

Usage:
  vastctl.py search [--maxq] [--max-price X] [--min-net MBPS]
                                    matching offers (cheapest first)
  vastctl.py up [OFFER_ID] [--maxq] [--max-price X] [--min-net MBPS]
                                    rent the best offer (or OFFER_ID), falling back down the queue
  vastctl.py status                 instance state + llama-server health (via SSH)
  vastctl.py logs                   start.sh / llama-server log (via SSH)
  vastctl.py tunnel                 open tunnel + relay (foreground; Ctrl+C closes both)
  vastctl.py ssh [COMMAND...]       shell on the instance, or run one command there
  vastctl.py test                   one short completion through the tunnel
  vastctl.py stop | start | destroy stop keeps the disk (weights), destroy deletes it

Offers are ranked by download-link tier, fastest first: 4000, 3000, 2000, 1500, 1000,
700, 400 Mb/s; cheapest within a tier. --min-net sets the floor of that descent.
Hosts charging more than $1.5 to pull the 250 GB of weights are skipped.

Relay: llama-server closes idle keep-alive connections after 5 s (compiled into its HTTP
library). Node clients reuse pooled connections and, over the tunnel's
latency, lose that race with "socket hang up". The relay keeps client connections open
for up to 10 min and sends every request upstream on a fresh connection.

Keys from ../.env: VAST_API_KEY (required), LLAMA_API_KEY (generated if absent).
"""
import argparse
import base64
import json
import os
import secrets
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENV_FILE = HERE.parent / ".env"
STATE = HERE / ".instance"
KNOWN_HOSTS = HERE / "known_hosts"
IMAGE = os.environ.get("VAST_IMAGE", "ghcr.io/persecurity/deepseek-runpod:0.1.4")
REVISION = "7cd42ba35d96db00d89feef3582a6e63214a56be"
DISK_GB = 320  # 250 GB weights + headroom
LOCAL_PORT = int(os.environ.get("LOCAL_PORT", "18080"))  # relay, used by clients
MAX_OUTPUT_TOKENS = 65536
TUNNEL_PORT = LOCAL_PORT + 1                              # raw ssh -L, used by the relay
HOP_BY_HOP = {"connection", "keep-alive", "proxy-connection", "transfer-encoding",
              "te", "trailer", "upgrade", "host", "content-length"}
ALLOWED = ("RTX PRO 6000", "A100", "H100", "H200")
QUERY = ("gpu_total_ram>=150 cpu_ram>=180 disk_space>=330 num_gpus<=2 "
         "reliability>=0.99 cuda_max_good>=12.8 "
         "rentable=true rented=false verified=true")
# Rebuilding per session only pays off on fast links: 250 GB at 2 Gb/s is ~17 min,
# at 0.9 Gb/s ~40 min of paid GPU time. Offers are ranked by link tier, fastest
# tier first, cheapest within a tier; MIN_NET_MBPS is the floor of the descent.
NET_TIERS_MBPS = (4000, 3000, 2000, 1500, 1000, 700, 400)
MIN_NET_MBPS = NET_TIERS_MBPS[-1]
MAX_DOWNLOAD_USD = 1.5
WEIGHTS_GB = 250
# Runs at container start (SSH launch mode): decode start.sh and run it detached.
ONSTART = ('chown root:root /root /root/.ssh /root/.ssh/authorized_keys; '
           'chmod go-w /root; chmod 700 /root/.ssh; chmod 600 /root/.ssh/authorized_keys; '
           'export CTX_SIZE=1048576; echo "$START_B64" | base64 -d > /root/start.sh; '
           'nohup bash /root/start.sh > /root/llama.log 2>&1 &')
PY = "/opt/worker/bin/python"


def env():
    vals = {}
    for line in ENV_FILE.read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            vals[k.strip()] = v.strip().strip("'\"")
    return vals


def ensure_llama_key(vals):
    if not vals.get("LLAMA_API_KEY"):
        vals["LLAMA_API_KEY"] = secrets.token_urlsafe(32)
        with ENV_FILE.open("a") as f:
            f.write(f"\nLLAMA_API_KEY={vals['LLAMA_API_KEY']}\n")
        print("Generated LLAMA_API_KEY and saved it to .env")
    return vals["LLAMA_API_KEY"]


class VastError(RuntimeError):
    pass


def vast(*args, raw=True, fatal=True):
    key = env().get("VAST_API_KEY")
    if not key:
        sys.exit("VAST_API_KEY missing in .env")
    # Global options must precede the command: "--args"/"--onstart-cmd" values follow it.
    cmd = ["vastai", "--api-key", key] + (["--raw"] if raw else []) + list(args)
    out = subprocess.run(cmd, capture_output=True, text=True)
    if out.returncode != 0:
        msg = f"vastai {' '.join(args[:2])} failed:\n{out.stderr or out.stdout}"
        if fatal:
            sys.exit(msg)
        raise VastError(msg)
    return json.loads(out.stdout) if raw else out.stdout


def download_min(o):
    """Lower bound for pulling the weights at the host's advertised link speed."""
    return WEIGHTS_GB * 8000 / max(o.get("inet_down") or 1, 1) / 60


def offers(maxq=False, max_price=None, min_net=MIN_NET_MBPS):
    rows = vast("search", "offers", f"{QUERY} inet_down>={min_net}", "-o", "dph_total")
    rows = [o for o in rows if any(a in o["gpu_name"] for a in ALLOWED)]
    rows = [o for o in rows if (o.get("inet_down_cost") or 0) * WEIGHTS_GB <= MAX_DOWNLOAD_USD]
    if not maxq:
        rows = [o for o in rows if "Max-Q" not in o["gpu_name"]]
    if max_price is not None:
        rows = [o for o in rows if o["dph_total"] <= max_price]
    # Descend tier by tier: every host of a faster tier precedes slower ones.
    for o in rows:
        o["_tier"] = next(t for t in NET_TIERS_MBPS + (0,) if (o.get("inet_down") or 0) >= t)
    rows.sort(key=lambda o: (-o["_tier"], o["dph_total"]))
    return rows


def show_offers(rows, n=15):
    print(f"{'offer':>10} {'gpu':24}{'$/h':>6}{'rel':>7}{'RAM':>6}{'disk':>6}{'net':>6}"
          f"{'tier':>6}{'disk$/d':>8}{'dl$':>6}{'dl min':>7}  location")
    for o in rows[:n]:
        disk_day = (o.get("storage_cost") or 0) * DISK_GB / 30
        dl = (o.get("inet_down_cost") or 0) * WEIGHTS_GB
        print(f"{o['id']:>10} {str(o['num_gpus'])+'x '+o['gpu_name']:24}{o['dph_total']:>6.2f}"
              f"{o.get('reliability2', o.get('reliability', 0)):>7.3f}{o['cpu_ram']/1000:>6.0f}"
              f"{o['disk_space']:>6.0f}{o.get('inet_down', 0):>6.0f}{o.get('_tier', 0):>6}"
              f"{disk_day:>8.2f}{dl:>6.2f}"
              f"{download_min(o):>7.0f}  {o.get('geolocation')}")


def instance_id():
    if not STATE.exists():
        sys.exit("No instance recorded; run 'up' first")
    return STATE.read_text().strip()


def ssh_target(info):
    """Prefer the direct port mapping of 22/tcp; fall back to Vast's SSH proxy."""
    # Some hosts expose a direct SSH mapping that rejects the instance's key
    # while Vast's SSH proxy still works. Allow persistent tunnels to select it.
    if os.environ.get("VAST_SSH_TRANSPORT") == "proxy":
        if info.get("ssh_host") and info.get("ssh_port"):
            return info["ssh_host"], str(info["ssh_port"])
        return None
    direct = (info.get("ports") or {}).get("22/tcp") or []
    if direct and info.get("public_ipaddr"):
        return info["public_ipaddr"].strip(), direct[0]["HostPort"]
    if info.get("ssh_host") and info.get("ssh_port"):
        return info["ssh_host"], str(info["ssh_port"])
    return None


def ssh_base(target, alive_interval=30):
    host, port = target
    return ["ssh", "-p", port, "-o", "StrictHostKeyChecking=accept-new",
            # Quoted: the path contains a space and ssh splits this option on whitespace.
            "-o", f'UserKnownHostsFile="{KNOWN_HOSTS}"', "-o", "ConnectTimeout=15",
            "-o", f"ServerAliveInterval={alive_interval}",
            "-o", "ServerAliveCountMax=3", f"root@{host}"]


def ssh_run(info, remote):
    target = ssh_target(info) or sys.exit("SSH not ready yet (no port assigned)")
    return subprocess.run(ssh_base(target) + [remote], capture_output=True, text=True)


def limit_completion_body(body, path):
    """Cap generation through the relay; llama-server's CLI default is overridable."""
    route = path.split("?", 1)[0].rstrip("/")
    if not body or route not in ("/v1/chat/completions", "/chat/completions",
                                 "/v1/completions", "/completions", "/completion"):
        return body
    try:
        data = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return body  # let the upstream server report invalid JSON
    if not isinstance(data, dict):
        return body
    primary = "n_predict" if route == "/completion" else "max_tokens"
    fields = {primary, "max_tokens", "max_completion_tokens", "n_predict"}
    limits = [value for field in fields if field in data
              and isinstance(value := data[field], int) and not isinstance(value, bool)
              and value >= 0]
    limit = min([MAX_OUTPUT_TOKENS, *limits])
    for field in fields:
        if field not in data and field != primary:
            continue
        value = data.get(field, MAX_OUTPUT_TOKENS)
        if isinstance(value, int) and not isinstance(value, bool):
            data[field] = limit
    return json.dumps(data).encode()


def make_relay_handler():
    import http.client
    from http.server import BaseHTTPRequestHandler

    class Relay(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"   # keep client connections alive...
        timeout = 600                   # ...for up to 10 min of idleness

        def log_message(self, fmt, *args):
            pass

        def handle(self):
            # Clients drop idle pooled connections at will; that is normal, not an error.
            try:
                super().handle()
            except (ConnectionResetError, BrokenPipeError, TimeoutError):
                self.close_connection = True

        def _relay(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else None
            body = limit_completion_body(body, self.path)
            headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP_BY_HOP}
            headers["Connection"] = "close"  # fresh upstream connection per request
            up = http.client.HTTPConnection("127.0.0.1", TUNNEL_PORT, timeout=3600)
            try:
                up.request(self.command, self.path, body=body, headers=headers)
                resp = up.getresponse()
            except (OSError, http.client.HTTPException) as e:
                up.close()
                msg = json.dumps({"error": {"message": f"tunnel/model unreachable: {e}",
                                            "type": "relay_error", "code": 502}}).encode()
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(msg)))
                self.end_headers()
                self.wfile.write(msg)
                return
            try:
                self.send_response(resp.status, resp.reason)
                for k, v in resp.getheaders():
                    if k.lower() not in HOP_BY_HOP:
                        self.send_header(k, v)
                if self.command == "HEAD" or resp.status in (204, 304):
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                # Stream chunk by chunk so SSE tokens reach the client immediately.
                while chunk := resp.read1(65536):
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                    self.wfile.flush()
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, TimeoutError, http.client.HTTPException):
                # End a truncated stream without a successful terminal chunk.
                # Clients can then report the failure rather than accept partial output.
                self.close_connection = True
            finally:
                up.close()

        do_GET = do_POST = do_PUT = do_DELETE = do_OPTIONS = do_HEAD = _relay

    return Relay


def run_reconnecting_tunnel_with_relay(ssh_cmd, reconnect_delay=2):
    """Keep the local API listening while SSH reconnects; never replay requests."""
    import threading
    from http.server import ThreadingHTTPServer

    stopped = threading.Event()

    def maintain_ssh():
        while not stopped.is_set():
            child = None
            try:
                child = subprocess.Popen(ssh_cmd)
                while child.poll() is None:
                    if stopped.wait(0.5):
                        return
                if not stopped.is_set():
                    print(f"SSH exited ({child.returncode}); reconnecting in {reconnect_delay}s",
                          flush=True)
            except OSError as exc:
                print(f"SSH could not start: {exc}; retrying in {reconnect_delay}s", flush=True)
            finally:
                if child is not None and child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait()
            if stopped.wait(reconnect_delay):
                return

    server = ThreadingHTTPServer(("127.0.0.1", LOCAL_PORT), make_relay_handler())
    server.daemon_threads = True
    worker = threading.Thread(target=maintain_ssh, daemon=True)
    worker.start()
    print(f"Model: http://127.0.0.1:{LOCAL_PORT}/v1 "
          f"(relay -> ssh :{TUNNEL_PORT}; automatic SSH reconnect)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stopped.set()
        server.server_close()
        worker.join(timeout=7)


def run_tunnel_with_relay(ssh_cmd, reconnect=False):
    if reconnect:
        return run_reconnecting_tunnel_with_relay(ssh_cmd)
    import socket
    import threading
    import time
    from http.server import ThreadingHTTPServer

    ssh = subprocess.Popen(ssh_cmd)
    try:
        for _ in range(60):  # wait for the forward to accept connections
            if ssh.poll() is not None:
                sys.exit(f"ssh exited with code {ssh.returncode}")
            try:
                socket.create_connection(("127.0.0.1", TUNNEL_PORT), timeout=1).close()
                break
            except OSError:
                time.sleep(0.5)
        else:
            sys.exit("SSH forward did not come up in 30 s")
        server = ThreadingHTTPServer(("127.0.0.1", LOCAL_PORT), make_relay_handler())
        server.daemon_threads = True
        # Stop the relay when ssh dies, so clients get a clean refusal, not a hang.
        threading.Thread(target=lambda: (ssh.wait(), server.shutdown()), daemon=True).start()
        print(f"Model: http://127.0.0.1:{LOCAL_PORT}/v1  (relay -> ssh :{TUNNEL_PORT}; Ctrl+C closes both)",
              flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        server.server_close()
        if ssh.poll() is not None:
            sys.exit(f"ssh tunnel closed (code {ssh.returncode})")
    finally:
        if ssh.poll() is None:
            ssh.terminate()
            ssh.wait(timeout=10)


def main():
    # "ssh [COMMAND...]": interactive shell or one remote command on the instance.
    if len(sys.argv) > 1 and sys.argv[1] == "ssh":
        info = vast("show", "instance", instance_id())
        target = ssh_target(info) or sys.exit("SSH not ready yet")
        os.execvp("ssh", ssh_base(target) + sys.argv[2:])
    p = argparse.ArgumentParser(usage=__doc__)
    p.add_argument("cmd", choices=["search", "up", "status", "logs", "tunnel", "test",
                                   "stop", "start", "destroy"])
    p.add_argument("offer", nargs="?")
    p.add_argument("--maxq", action="store_true")
    p.add_argument("--max-price", type=float)
    p.add_argument("--min-net", type=int, default=MIN_NET_MBPS,
                   help=f"floor of the link-speed descent in Mb/s (default {MIN_NET_MBPS})")
    a = p.parse_args()

    if a.cmd == "search":
        show_offers(offers(a.maxq, a.max_price, a.min_net))
        return
    if a.cmd == "up":
        if STATE.exists():
            sys.exit(f"Instance {STATE.read_text().strip()} already recorded; destroy it first")
        rows = offers(a.maxq, a.max_price, a.min_net)
        if a.offer:
            rows = [o for o in rows if str(o["id"]) == a.offer]
        if not rows:
            sys.exit(f"No matching offers down to {a.min_net} Mb/s; retry later")
        key = ensure_llama_key(env())
        script = base64.b64encode((HERE / "start.sh").read_bytes()).decode()
        env_opts = (f"-e LLAMA_API_KEY={key} -e MODEL_REVISION={REVISION} "
                    f"-e LLAMA_HOST=127.0.0.1 -e START_B64={script}")
        # Walk the queue (fastest tier first); an offer can vanish between search and rent.
        for o in rows:
            print(f"Trying tier >= {o['_tier']} Mb/s:")
            show_offers([o])
            try:
                res = vast("create", "instance", str(o["id"]), "--image", IMAGE,
                           "--disk", str(DISK_GB), "--label", "deepseek-v41-flash",
                           "--env", env_opts, "--cancel-unavail",
                           "--ssh", "--direct", "--onstart-cmd", ONSTART, fatal=False)
            except VastError as e:
                print(f"  rent failed, next offer: {str(e).splitlines()[-1][:160]}")
                continue
            STATE.write_text(str(res["new_contract"]))
            print(f"Created instance {res['new_contract']} at ${o['dph_total']:.2f}/h "
                  f"(link {o.get('inet_down', 0):.0f} Mb/s, ~{download_min(o):.0f} min download)")
            return
        sys.exit("Every matching offer failed to rent; retry later")

    iid = instance_id()
    if a.cmd in ("stop", "start"):
        print(vast(a.cmd, "instance", iid, raw=False))
        return
    if a.cmd == "destroy":
        print(vast("destroy", "instance", iid, "-y", raw=False))
        # Forget the instance only once Vast no longer lists it as active.
        alive = [i for i in vast("show", "instances")
                 if str(i["id"]) == iid and i.get("intended_status") != "destroyed"]
        if alive:
            sys.exit(f"Instance {iid} still listed ({alive[0].get('intended_status')}); state kept")
        STATE.unlink()
        return

    info = vast("show", "instance", iid)
    if a.cmd == "status":
        print(f"state={info.get('actual_status')} intended={info.get('intended_status')} "
              f"${info.get('dph_total', 0):.2f}/h  gpu={info.get('num_gpus')}x {info.get('gpu_name')}")
        target = ssh_target(info)
        print("ssh:", " ".join(ssh_base(target)) if target else "(not assigned yet)")
        if target:
            r = ssh_run(info, f"{PY} -c \"import urllib.request as u;"
                              f"print(u.urlopen('http://127.0.0.1:8080/health',timeout=3).read().decode())\"")
            print("health:", (r.stdout.strip() or "not ready - " + r.stderr.strip()[-200:]))
    elif a.cmd == "logs":
        r = ssh_run(info, "tail -n 40 /root/llama.log")
        print(r.stdout or r.stderr)
    elif a.cmd == "tunnel":
        target = ssh_target(info) or sys.exit("SSH not ready yet")
        cmd = ssh_base(target)[:-1] + ["-N", "-o", "ExitOnForwardFailure=yes",
                                       "-L", f"{TUNNEL_PORT}:127.0.0.1:8080", ssh_base(target)[-1]]
        print("Tunnel:", " ".join(cmd))
        run_tunnel_with_relay(cmd)
    elif a.cmd == "test":
        req = urllib.request.Request(
            f"http://127.0.0.1:{LOCAL_PORT}/v1/chat/completions",
            headers={"Authorization": f"Bearer {env()['LLAMA_API_KEY']}",
                     "Content-Type": "application/json"},
            data=json.dumps({"model": "deepseek-local", "max_tokens": 64, "messages": [
                {"role": "user", "content": "Przywitaj się krótko po polsku."}]}).encode())
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                body = json.load(r)
        except OSError as e:
            sys.exit(f"No answer on localhost:{LOCAL_PORT} - is 'vastctl.py tunnel' running? ({e})")
        print(body["choices"][0]["message"]["content"])
        print("timings:", body.get("timings"))


if __name__ == "__main__":
    main()
