# Local DeepSeek V4.1 Flash and GLM 5.3 on Vast.ai

How to rent a GPU server on [Vast.ai](https://vast.ai), run a **reduced-refusal local model**
on it (DeepSeek V4.1 Flash or GLM 5.3), reach it from your workstation over an SSH
tunnel, and plug it into T3 Code as the `vast` / `vast-glm` providers.

> **Authorized labs only.** These builds have reduced refusal behaviour, so scope
> enforcement is the operator's responsibility. Use them only for systems you own or
> have written permission to test, keep a human in the loop (HITL) for destructive or
> noisy actions, and read [Safety](#8-safety) before pointing customer data at them.

Everything lives in [`models/`](../../models/) and [`t3-code/`](../../t3-code/):

```
models/
  .env.example              # copy to .env (git-ignored): VAST_API_KEY, LLAMA_API_KEY
  vast/                     # DeepSeek V4.1 Flash controller
    vastctl.py              # search / up / status / logs / tunnel / test / stop / start / destroy
    start.sh                # runs INSIDE the instance: download GGUF, verify, start llama-server
    docker_relay.py         # optional: expose the relay on the Docker bridge (172.17.0.1:18082)
    shannon-models.json     # Shannon provider config (points at the Docker relay)
    shannon-deepseek        # Shannon wrapper (set SHANNON_DIR)
  glm/                      # GLM 5.3 (Huihui abliterated GGUF) controller
    glmctl.py  start.sh  preflight.sh  test_*.py  README.md
  deepseek-image/           # Dockerfile + worker.py used to build the DeepSeek image
t3-code/
  pi-vast                   # Pi launcher used by the T3 providers (reads LLAMA_API_KEY from .env)
  models.json               # Pi provider definitions: vast (:18080), vast-glm (:18090)
  install.py                # registers the `vast` provider in ~/.t3/userdata/settings.json
  install-glm.py            # registers the `vast-glm` provider
  install-tunnel-service.py / install-glm-tunnel-service.py   # systemd --user tunnel services
examples/provider-instances.example.json    # sanitized T3 provider JSON (vast, vast-glm included)
```

Run all commands from the repo root; the scripts find `models/.env` relative to
their own location.

## 1. Prerequisites

| Need | Details |
| --- | --- |
| Vast.ai account + credit | Create an API key in the Vast.ai console. Instances bill per hour for as long as they exist. |
| `vastai` CLI | `pip install vastai` (the controllers shell out to `vastai --api-key ... --raw`). |
| SSH key | Default `ssh` key of your user (e.g. `~/.ssh/id_rsa`); **add the public key to your Vast.ai account** before renting. Access to the model is SSH-only; nothing is exposed publicly. |
| Local tools | `python3`, `ssh`, `curl`. Node.js >= 22.19 for `t3-code/pi-vast`. |
| Disk | DeepSeek: instance disk 320 GB (weights ~250 GB). GLM: instance disk 260 GB (weights ~217 GB). |
| VRAM | DeepSeek: >= 150 GB (<= 2 GPUs: RTX PRO 6000 / A100 / H100 / H200). GLM: ~350 GB at 1M context, ~245 GB at 128K (see `glmctl.py search`). |

**DeepSeek or GLM?**

| | DeepSeek V4.1 Flash (`vast/`) | GLM 5.3 (`glm/`) |
| --- | --- | --- |
| Weights | `Abiray/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-IQ2_XXS-GGUF` (~250 GB) | `huihui-ai/Huihui-GLM-5.3-abliterated-GGUF`, quant `UD-IQ1_S` (~217 GB) |
| Hardware / cost | Smaller box (<= 2 GPUs); roughly $3-4/h in earlier sessions | Needs ~4 big GPUs at 1M ctx (or fewer at `--128k`); roughly $9/h at 1M, ~$2-9/h at 128K |
| Local URL | `http://127.0.0.1:18080/v1` | `http://127.0.0.1:18090/v1` |
| Model name | `deepseek-local` | `glm-abliterated` |
| Pick it when | Default, cheaper, quick sessions | You want a larger model and accept the cost and the very aggressive IQ1_S quant (noticeably weaker on long reasoning / precise code) |

Both deployments are independent (own instance record, own ports, own `known_hosts`) and
can run at the same time. Prices are from past sessions; always check `search` output.

## 2. Secrets

Create `models/.env` (never committed; `.gitignore` covers `.env`, `*.env`,
`.instance*`, `known_hosts`, runtime artifacts):

```bash
cp models/.env.example models/.env
$EDITOR models/.env
```

| Variable | Purpose |
| --- | --- |
| `VAST_API_KEY` | Required. Used by `vastctl.py` / `glmctl.py` to talk to Vast.ai. |
| `LLAMA_API_KEY` | Bearer token for the llama-server on the instance. If empty, `up` generates one and writes it. Same key for DeepSeek and GLM; clients send `Authorization: Bearer ...`. |

`T3`/Pi reads only `LLAMA_API_KEY` from this file (`VAST_ENV_FILE` overrides the path).
Never paste these keys into docs, issues, provider JSON or chat logs.

## 3. DeepSeek V4.1 Flash on Vast.ai

`models/vast/vastctl.py` (usage from `python3 models/vast/vastctl.py --help`):

```
vastctl.py search [--maxq] [--max-price X] [--min-net MBPS]   matching offers (cheapest first)
vastctl.py up [OFFER_ID] [--maxq] [--max-price X] [--min-net MBPS]   rent best offer (or OFFER_ID)
vastctl.py status      instance state + llama-server health (via SSH)
vastctl.py logs        start.sh / llama-server log (via SSH)
vastctl.py tunnel      open SSH tunnel + local relay (foreground; Ctrl+C closes both)
vastctl.py ssh [CMD]   shell on the instance, or run one command there
vastctl.py test        one short completion through the tunnel
vastctl.py stop | start | destroy    stop keeps the disk (weights), destroy deletes it
```

Typical session:

```bash
python3 models/vast/vastctl.py search --max-price 5   # review offers first
python3 models/vast/vastctl.py up --max-price 5       # rent; ~3-7 min to ready
python3 models/vast/vastctl.py status                 # repeat until health is ok
python3 models/vast/vastctl.py tunnel                 # leave this terminal open
python3 models/vast/vastctl.py test                   # from another terminal
python3 models/vast/vastctl.py destroy                # when you are done
```

Details from the code:

- Offers are filtered by `gpu_total_ram>=150 cpu_ram>=180 disk_space>=330 num_gpus<=2
  reliability>=0.99 cuda_max_good>=12.8 verified=true` and GPU names `RTX PRO 6000`,
  `A100`, `H100`, `H200`. They are ranked by download-link tier (4000, 3000, 2000, 1500,
  1000, 700, 400 Mb/s; `--min-net` sets the floor), cheapest within a tier. Hosts that
  charge more than $1.5 to pull the weights are skipped.
- `up` refuses to run if `vast/.instance` already exists; `destroy` first.
- The instance runs image `ghcr.io/persecurity/deepseek-runpod:0.1.4` unless `VAST_IMAGE`
  is set (`IMAGE` in `vastctl.py`). Build your own from
  [`models/deepseek-image/`](../../models/deepseek-image/) (llama.cpp CUDA
  base + `worker.py`'s pinned file list), push it to a registry you control, and set
  `VAST_IMAGE` to that tag. `start.sh` then downloads the 6 GGUF shards of the pinned revision, verifies
  sizes/headers and launches `llama-server` on `127.0.0.1:8080` inside the instance with
  `--api-key $LLAMA_API_KEY`, `--ctx-size ${CTX_SIZE:-1048576}`, alias `deepseek-local`.
- `--maxq` also includes `Max-Q` GPU variants, which are excluded by default.

## 4. GLM 5.3 on Vast.ai

`models/glm/glmctl.py` (usage from `python3 models/glm/glmctl.py --help`):

```
glmctl.py search [--fast] [--machine-id ID] [--max-price X] [--hours H] [--128k | --ctx N] [--unverified]
glmctl.py up [OFFER_ID] [--fast] [--machine-id ID] [--max-price X] [--hours H] [--128k | --ctx N] [--unverified]
glmctl.py status | logs | tunnel | test | ssh [CMD...]
glmctl.py stop | start | destroy      stop keeps the disk (weights), destroy deletes it
```

Context flags (mutually exclusive): `--1m` (default, 1048576, ~350 GB VRAM), `--128k`
(131072, ~245 GB VRAM), `--ctx N`.

Recommended session (fast host profile):

```bash
python3 models/glm/glmctl.py search --fast --max-price 10
python3 models/glm/glmctl.py up --fast --max-price 10     # or: up OFFER_ID --fast ...
python3 models/glm/glmctl.py status                        # repeat until 6/6 files + health 200
python3 models/glm/glmctl.py tunnel                        # leave open
python3 models/glm/glmctl.py test
python3 models/glm/glmctl.py destroy                       # when finished
```

- `--fast` requires <= 4 GPUs, >= 380 GB VRAM, >= 480 GB RAM, >= 4 Gb/s network and
  >= 3 GB/s advertised disk, defaults to a $10/h cap **including** the 260 GB disk, and
  makes the preflight mandatory.
- **Preflight** (`preflight.sh`) is uploaded and run before `start.sh` on `up --fast`:
  1 GiB direct-I/O disk write >= 250 MB/s and read >= 500 MB/s, Hugging Face transfer
  >= 50 MB/s on a 128 MiB range request, correct HTTP `206` + exact size. Override with
  `PREFLIGHT_MIN_WRITE_MBPS`, `PREFLIGHT_MIN_READ_MBPS`, `PREFLIGHT_MIN_HF_MBPS`. A failed
  preflight blocks the download but does **not** end the rental: check `logs`, then
  `stop`/`destroy`.
- After `up`, the controller reads the real hourly price from the Vast API; if it exceeds
  `--max-price` (or cannot be confirmed) it sends `stop` and keeps the ID for inspection.
  A stopped instance still pays for its disk.
- Instance image `ghcr.io/ggml-org/llama.cpp:server-cuda-b11960`; weights are pinned to
  revision `d91866de...` (`UD-IQ1_S`, 6 shards). `start.sh` downloads with `curl` plus a
  stall watchdog (`DOWNLOAD_CHECK_INTERVAL`, `DOWNLOAD_STALL_TIMEOUT`,
  `DOWNLOAD_RETRY_DELAY`, `DOWNLOAD_MAX_ATTEMPTS`), checks sha256 of every shard, then
  serves `llama-server` on `127.0.0.1:8080` with alias `glm-abliterated`.
- Ready means: **6/6 verified files, `/health` returns HTTP 200 `{"status":"ok"}`, and
  `glmctl.py test` answers.** `503 Loading model` means it is still loading.
- GLM uses the Vast SSH **proxy** transport by default (`VAST_SSH_TRANSPORT=proxy`);
  set `VAST_SSH_TRANSPORT=direct` to use the host's direct port instead.
- Reasoning: the chat template accepts only `reasoning_effort` `low` / `high`; anything
  else (including unset) means `max`, which can burn the whole `max_tokens` on thinking.
  `start.sh` defaults to `low` (`REASONING_DEFAULT`). With `"reasoning_effort":"high"`
  use `max_tokens >= 8000`.
- Offline tests (no GPU/internet): `python3 -m unittest discover -s models/glm -p 'test_*.py' -v`.

## 5. Local tunnels and ports

Verified in the scripts (`LOCAL_PORT`, `TUNNEL_PORT = LOCAL_PORT + 1`):

| Model | Clients connect to | Raw `ssh -L` port | Remote (inside instance) | Model name |
| --- | --- | --- | --- | --- |
| DeepSeek | `http://127.0.0.1:18080/v1` (`LOCAL_PORT`, env override) | `18081` | `127.0.0.1:8080` | `deepseek-local` |
| GLM | `http://127.0.0.1:18090/v1` (`GLM_LOCAL_PORT`, env override) | `18091` | `127.0.0.1:8080` | `glm-abliterated` |
| DeepSeek, Docker bridge (optional) | `http://172.17.0.1:18082/v1` via `docker_relay.py` | - | forwards to `127.0.0.1:18080` | `deepseek-local` |

`tunnel` also starts a small local **relay**: llama-server closes idle keep-alive
connections after 5 s, which makes Node clients fail with `socket hang up`. The relay
keeps client connections open and opens a fresh upstream connection per request. It also
caps completion requests at `max_tokens` 65536 (shared relay code in `vastctl.py`, so this
applies to the GLM relay too, whatever `models.json` says; shorter client limits are kept,
and it defaults to 65536 when unset). The GLM tunnel additionally reconnects SSH automatically (keepalive 10 s); new
requests get HTTP `502` during a gap, and interrupted requests must be retried by the client.

Smoke test (DeepSeek; swap port/model for GLM):

```bash
curl -sS http://127.0.0.1:18080/v1/chat/completions \
  -H "Authorization: Bearer $(grep '^LLAMA_API_KEY=' models/.env | cut -d= -f2-)" \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-local","max_tokens":128,"messages":[{"role":"user","content":"Say hi"}]}'
```

Optional systemd user services keep the tunnels alive (they use the instance already
recorded in `.instance`; they do not rent anything):

```bash
python3 t3-code/install-tunnel-service.py       # deepseek-vast-tunnel.service (:18080)
python3 t3-code/install-glm-tunnel-service.py   # glm-vast-tunnel.service (:18090)
systemctl --user restart deepseek-vast-tunnel.service   # after the instance changes
```

Do not run a manual `tunnel` on the same ports while a service is active.

## 6. Wire into T3 Code (`vast` and `vast-glm`)

1. Install the Pi runtime next to the launcher (Node.js >= 22.19):
   ```bash
   cd t3-code
   npm install --prefix runtime --ignore-scripts --no-audit --no-fund
   chmod +x pi-vast
   ```
2. Register providers, either with the installers (they back up `settings.json` and add
   only their own instance):
   ```bash
   python3 install.py        # adds "vast"     (DeepSeek, deepseek-local)
   python3 install-glm.py    # adds "vast-glm" (GLM, glm-abliterated)
   ```
   or merge this into `~/.t3/userdata/settings.json` (`providerInstances`), replacing the
   placeholder path:
   ```json
   {
     "providerInstances": {
       "vast": {
         "driver": "pi",
         "displayName": "DeepSeek — Vast.ai",
         "enabled": true,
         "config": {
           "enabled": true,
           "binaryPath": "/ABS/PATH/TO/offensive-harness/t3-code/pi-vast",
           "launchArgs": "--provider vast --model deepseek-local",
           "customModels": [
             { "slug": "vast/deepseek-local", "name": "DeepSeek V4.1 Flash — Vast.ai" }
           ]
         }
       },
       "vast-glm": {
         "driver": "pi",
         "displayName": "GLM-5.3 — Vast.ai",
         "enabled": true,
         "config": {
           "enabled": true,
           "binaryPath": "/ABS/PATH/TO/offensive-harness/t3-code/pi-vast",
           "launchArgs": "--provider vast-glm --model glm-abliterated",
           "customModels": [
             { "slug": "vast-glm/glm-abliterated", "name": "GLM-5.3 — Vast.ai" }
           ]
         }
       }
     }
   }
   ```
   (The same entries are in [`examples/provider-instances.example.json`](../../examples/provider-instances.example.json).)
3. `t3-code/models.json` defines the Pi providers: `vast` -> `127.0.0.1:18080`,
   `vast-glm` -> `127.0.0.1:18090`, both with `apiKey: ${LLAMA_API_KEY}` (resolved from the
   environment by `pi-vast`, never stored in T3 settings). Defaults: DeepSeek
   `contextWindow 1048576` / `maxTokens 65536`; GLM `contextWindow 1048576` /
   `maxTokens 393216`. If you rented GLM with `--128k`, set GLM to `131072` / `32768` in
   `models.json` and start a new Pi session.
4. `pi-vast` copies `models.json` into its git-ignored `t3-code/agent/` directory, loads
   `LLAMA_API_KEY` from `models/.env`, and runs the HexStrike / Graphiti readiness
   check when `$HEXSTRIKE_ROOT/ensure-harness.sh` is present.
   `HARNESS_ENSURE_SCRIPT` overrides that path. `HARNESS_ENSURE=0` skips the check.
   If HexStrike is not installed, preflight is skipped.
5. Sanity checks without calling a model: `./pi-vast --version`, `./pi-vast --list-models vast`.
6. Start the tunnel (section 5), then pick **DeepSeek — Vast.ai** or **GLM-5.3 — Vast.ai** in T3.

## 7. Stop, destroy, cost hygiene

- Billing runs while the instance **exists**. After a session run `destroy`
  (`vastctl.py destroy` / `glmctl.py destroy`).
- `stop` keeps the disk (and weights) but a stopped instance still pays for storage
  (earlier measurements: a few USD/day for these disk sizes). Re-downloading costs
  roughly $1 (DeepSeek) to $8 (GLM, on a host with per-GB transfer fees), so `stop` only
  pays off for short pauses; `start` resumes a stopped instance.
- Use `--max-price` on every `search`/`up`. For GLM also check the `dl$` column
  (transfer fee) and `--hours` to rank by total session cost.
- Disable the tunnel service after destroying: `systemctl --user disable --now
  deepseek-vast-tunnel.service` / `glm-vast-tunnel.service`.
- Check the Vast.ai console periodically for forgotten instances. The local `.instance`
  files are git-ignored; losing them does not stop billing.

## 8. Safety

- Authorized targets only: owned systems, labs, or written scope. These builds have
  reduced refusal behaviour, so scope enforcement and all guardrails are the operator's
  responsibility.
- Keep **HITL**: require human approval before destructive, high-noise or out-of-scope
  actions.
- The model runs on a **rented third-party host**. Prompts, tool output and any pasted
  evidence leave your machine (encrypted over SSH, but processed on hardware you do not
  control). Do not send customer data, credentials or regulated data unless your contract
  and the engagement allow it; redact first, and `destroy` the instance (wipes the disk)
  afterwards.
- Never expose llama-server publicly. It binds `127.0.0.1` on the instance and is reached
  only through your SSH tunnel with a bearer key.
- Keep `.env`, `.instance*`, `known_hosts` and verification dumps out of git (see `.gitignore`).
