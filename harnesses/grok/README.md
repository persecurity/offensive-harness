# Grok Build harness (T3 `grok` driver)

- **Launcher:** `grok-harness` (in this directory).
- **Readiness script:** `ensure-harness.sh` (the launcher execs `$ROOT/ensure-harness.sh`).
- **Binary:** `$HOME/.grok/bin/grok` (override with `HARNESS_GROK_BIN`).
- **Behavior:** on `agent`, checks HexStrike + Graphiti readiness; exit `10` means
  degraded (Graphiti unavailable) and sets `HARNESS_GRAPHITI_UNAVAILABLE=1`.

> `ensure-harness.sh` expects a live HexStrike tree beside it (`.venv/bin/python`,
> `scripts/check-harness-mcp.py`, `.run/`). Copy these two files into your HexStrike
> checkout, or point `ROOT` at it, for the readiness checks to run.

- **Adapter:** [`../../t3-code/harness-maintenance/adapters/grok-runtime.md`](../../t3-code/harness-maintenance/adapters/grok-runtime.md)
- **Ops skill:** [`../../shared/skills/pentest-ops-brain/`](../../shared/skills/pentest-ops-brain/)
  (`skills/pentest-ops-brain` remains a compatibility symlink)
- **Shared prompt:** [`../../shared/AGENTS.md`](../../shared/AGENTS.md)

