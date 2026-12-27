---
name: ares-ad-swarm
description: >
  Run the local dreadnode/ares Active Directory multi-agent swarm for authorized
  HTB/CPTS labs. Use for assumed-breach AD, Domain Admin hunting, or /ares-ad-swarm.
---

# Active Directory agent swarm (Ares)

Use this skill only against systems with written authorization (own lab, contracted
engagement, HTB/CPTS lab). HexStrike, Strix, and Ares stay separate:

| Piece | Job |
| --- | --- |
| **HexStrike AI** | Recon / MCP toolkit (`hexstrike-ai`, plus `strix_*` tools on that server) |
| **Strix** | Web / API pentest (launched through HexStrike MCP, not a second MCP server) |
| **Ares** | AD multi-agent swarm (`ares orchestrator` + 7 Red Team workers over Redis) |

Do not replace HexStrike or Strix with Ares. Do not edit `maintain.py`: it only
syncs `pentest-ops-brain`. This skill is opt-in under `skills/ares-ad-swarm/`.

## When to launch Ares

Launch the swarm only when all of these hold; otherwise leave it stopped:

- The written scope includes an Active Directory domain (assumed-breach, HTB/CPTS, or a contracted AD test). HexStrike plus Strix alone already covers web, API, and pure recon targets.
- The `ares` binary resolves (`PATH` or `ARES_BIN`) and `ares/.env` holds real values, not `REPLACE_ME` / `PLACEHOLDER` placeholders.
- HITL: announce `start`, `submit`, and `inject-credential` with their targets before running. They are local processes, but password spraying and hash cracking count as noisy actions under the `pentest-ops-brain` skill.

Skip Ares for: web/API-only scopes, quick single-host checks, or when the operator asked for manual, scripted, or HexStrike/Strix work.

Launch order — each step only after the previous one succeeds:

1. `scripts/ares-swarm.sh doctor` — fix every failure before anything else; never start the swarm to test readiness.
2. `scripts/ares-swarm.sh start` (cut workers with `--roles`; preview with `--dry-run`).
3. `scripts/ares-swarm.sh submit ...` then `inject-credential ...` with targets from the written scope only.
4. During the round: `scripts/ares-swarm.sh status`, then `loot --latest` / `report --latest`.
5. End of the round: `scripts/ares-swarm.sh stop` and report the loot/report paths and remaining limitations.

One swarm at a time. If `status` shows stale PID files, follow the repository README disable/revert procedure instead of killing processes.

## Roles

Red Team workers (Ares `config validate` expected_roles, minus orchestrator):

`recon`, `credential_access`, `cracker`, `acl`, `privesc`, `lateral`, `coercion`

Workers read `ARES_WORKER_ROLE` (legacy positional `ares worker <role>` is ignored).

## Setup

1. Build or install the MIT-licensed [dreadnode/ares](https://github.com/dreadnode/ares) binary. Set `ARES_BIN` if it is not on `PATH`.
2. `cp ares/.env.example ares/.env` and fill placeholders (`OPENAI_API_KEY=sk-REPLACE_ME`).
3. `scripts/ares-swarm.sh doctor`
4. `scripts/ares-swarm.sh start` (or `start --roles recon,credential_access --dry-run`)

Local Redis: `docker compose -f ares/docker-compose.yml up -d` binds `127.0.0.1:6379:6379` only. HTB/CPTS `tun0` VPN applies to worker tools on the host, not to this Redis container.

## LLM prefixes (from ares-llm `create_provider`)

- `openai/<model>` — OpenAI Chat Completions; `OPENAI_API_KEY` required. Bare `gpt-*` / `o1` / `o3` / `o4` also route here.
- `openai/<provider>/<model>` — only the first `openai/` is stripped, so `openai/anthropic/claude-sonnet-4` sends model id `anthropic/claude-sonnet-4` (OpenRouter-style). `OPENAI_BASE_URL` is **not** read by current Rust (`OpenAiProvider::new(api_key, None)` always hits `https://api.openai.com/v1/chat/completions`).
- `ollama/<model>` — `{OLLAMA_BASE_URL}/v1/chat/completions` (default `http://localhost:11434`). This is the only Rust path that overrides the completions URL; point `OLLAMA_BASE_URL` at local vLLM **without** `/v1`.
- `anthropic/<model>` — `ANTHROPIC_API_KEY`. Any other unprefixed name defaults to Anthropic.
- `ARES_LLM_MODEL` overrides `agents.orchestrator.model`. `ARES_MODEL_FOR_*` is README-only; the binary does not read it — set `agents.<role>.model` in `ares/ares.local.yaml`.

## CPTS / HTB assumed-breach workflow

```bash
scripts/ares-swarm.sh doctor
scripts/ares-swarm.sh start --roles all
scripts/ares-swarm.sh submit lab.htb lab.htb --ips 10.129.0.10 --username USER --password 'PLACEHOLDER'
scripts/ares-swarm.sh inject-credential op-REPLACE_ME USER 'PLACEHOLDER' --domain lab.htb
scripts/ares-swarm.sh loot --latest
scripts/ares-swarm.sh report --latest
scripts/ares-swarm.sh stop
```

`submit` maps to `ares ops submit <target> <domain> --ips ... --username ... --password ...`.
`inject-credential` maps to `ares ops inject-credential <operation_id> <username> <password> --domain ...`.
The wrapper loads `ares/.env`, `ARES_REDIS_URL`, and `ARES_CONFIG` and rejects Redis URLs with credentials.

`ares orchestrator` requires `ARES_OPERATION_ID` (plain id or JSON payload). Set it in `ares/.env` after submit, or export it before `start`.

## Disable / revert

Follow the disable and revert procedure in the repository README.
