# T3 Code harnesses (Grok, Sol 5.6, OpenRouter)

These notes describe the three operator harnesses wired into T3 Code for authorized pentest coaching and lab work. Merge the example JSON into `~/.t3/userdata/settings.json` (or re-add providers in the T3 UI). Never commit real API keys.

All paths below are relative to this repository (`offensive-harness/`).

## 1. Grok Build (`driver: grok`)

- **Role:** strategist / HITL coach for the HexStrike harness (`pentest-ops-brain`).
- **Launcher:** `harnesses/grok/grok-harness`.
- **Sibling script:** `harnesses/grok/ensure-harness.sh` (the launcher execs `$ROOT/ensure-harness.sh`).
- **Binary:** `$HOME/.grok/bin/grok` (override with `HARNESS_GROK_BIN`).
- **Behavior:** on `agent`, runs `ensure-harness.sh --status-exit-code`, then execs Grok. Exit `10` sets `HARNESS_GRAPHITI_UNAVAILABLE=1` and continues without Graphiti.
- **Note:** `ensure-harness.sh` expects the HexStrike runtime (`.venv`, `scripts/check-harness-mcp.py`) next to it in a live HexStrike tree; copy it there or adjust `ROOT`.
- **Shared adapters:** `t3-code/harness-maintenance/adapters/grok-runtime.md`

## 2. Sol 5.6 / GPT-5.6-Sol (`driver: codex`)

- **Role:** Codex-backed coding/ops agent with model slug `gpt-5.6-sol`.
- **Binary:** system Codex, typically `/usr/lib/chatgpt/resources/codex` (not vendored here).
- **Home:** `~/.codex` (do not commit).
- **Default selection (example):** `instanceId: codex`, `model: gpt-5.6-sol`.
- **Wrapper notes:** `harnesses/chatgpt/README.md`
- **Shared adapters:** `t3-code/harness-maintenance/adapters/codex-runtime.md`
- **Skills:** non-secret skill copies under `t3-code/codex-skills/` and `skills/`.

## 3. OpenRouter (`driver: pi`)

- **Role:** Pi coding agent routed through OpenRouter (multi-model gateway).
- **Launcher:** `harnesses/openrouter/pi-openrouter`.
- **Runtime:** the launcher expects a `runtime/node_modules/@earendil-works/pi-coding-agent` bundle next to it (run `npm install` in a `runtime/` dir; `node_modules` is gitignored).
- **State dir:** `PI_CODING_AGENT_DIR=$HOME/.t3/userdata/pi-openrouter` (mode `700`).
- **Secret:** set `OPENROUTER_API_KEY` in the T3 provider environment (sensitive) or your shell; never in git.
- **Models:** discovered into `models-store.json` under the state dir (local only).
- **Readiness:** same discovery order as Pi Vast: default `$HEXSTRIKE_ROOT/ensure-harness.sh`,
  `HARNESS_ENSURE_SCRIPT` override, `HARNESS_ENSURE=0` opt-out. Missing HexStrike script skips preflight.
- **Shared adapters:** `t3-code/harness-maintenance/adapters/pi-runtime.md`

## Related local providers (optional)

Also present in `t3-code/models.json` but not the focus of this doc:

- `vast` — DeepSeek V4.1 Flash on Vast.ai (`127.0.0.1:18080`)
- `vast-glm` — GLM-5.3 on Vast.ai (`127.0.0.1:18090`)

## Workspace router

The canonical workspace router is [`shared/AGENTS.md`](../../shared/AGENTS.md).
[`examples/AGENTS.md`](../../examples/AGENTS.md) is a compatibility symlink to that file.
Copy it into an engagement or lab workspace, or run `scripts/init-engagement.sh`,
so Grok, Codex, and Pi/OpenRouter/Vast load `pentest-ops-brain` for authorized
target tests, discover `hexstrike-ai`, `graphiti-memory`, `burp`, and `strix`
before raw shell fallbacks, and keep scope plus HITL approval in force.

## Safety

- Authorized labs / owned scope only.
- HITL before loud or irreversible actions.
- Client or production data must not go to uncensored / third-party model gateways.
- Keep `.env`, `~/.t3/userdata/secrets`, Codex home, and instance JSON out of git.

