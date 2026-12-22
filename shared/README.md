# Shared harness prompt and skills

This directory is the canonical source for instructions that Grok, OpenRouter, and Vast consume by default.

| Path | Role |
| --- | --- |
| `AGENTS.md` | Workspace router loaded by T3 Code |
| `skills/pentest-ops-brain/` | Shared HITL operations skill |
| `skills/offensive-*/` | Shared offensive skill pack |

Harness-specific launchers, model settings, GPU/tunnel config, and tool-discovery adapters stay in `harnesses/`, `t3-code/`, and `t3-code/harness-maintenance/adapters/`.

Compatibility links:

- `examples/AGENTS.md` → `shared/AGENTS.md`
- `skills/pentest-ops-brain` → `shared/skills/pentest-ops-brain`
- `t3-code/harness-maintenance/shared-skill` → `shared/skills/pentest-ops-brain`
- `t3-code/harness-maintenance/skills` → `shared/skills`
