# Offensive Harness

AI coding-agent harnesses for authorized security testing and labs: T3 Code harnesses for Grok, ChatGPT / Sol 5.6, and OpenRouter, shared maintenance tooling, offensive skill packs, and Vast.ai local DeepSeek / GLM tooling.

## Authorized use

Use this project only against systems you own or have **written permission** to test:
your own lab, a contracted engagement, or a platform whose rules allow the work.
You are responsible for staying inside that scope and for complying with applicable law.

Reduced-refusal local models do not decide what is in scope. Keep a human in the loop
before destructive, high-noise, or irreversible actions. Do not point these harnesses,
skills, or models at systems outside the written authorization.

Stealth and low-noise technique in the skills is engagement OPSEC (staying inside the
detection budget of an authorized test). It is not guidance for hiding unauthorized access.

## Harnesses

| Harness | T3 driver | Model | Entry point | Notes |
| --- | --- | --- | --- | --- |
| **Grok Build** | `grok` | Grok | `harnesses/grok/grok-harness` | Strategist / HITL coach; checks HexStrike + Graphiti readiness via `ensure-harness.sh` |
| **ChatGPT / Sol 5.6** | `codex` | `gpt-5.6-sol` | system Codex binary (`/usr/lib/chatgpt/resources/codex`) | Coding/ops agent; wrapper docs in `harnesses/chatgpt/` (no binary vendored) |
| **OpenRouter** | `pi` | multi-model | `harnesses/openrouter/pi-openrouter` | Pi agent via OpenRouter gateway; needs `OPENROUTER_API_KEY`; runs `ensure-harness.sh` by default |

Setup notes and sanitized provider JSON: [`docs/t3-harnesses/`](docs/t3-harnesses/) and
[`examples/provider-instances.example.json`](examples/provider-instances.example.json).

## Local DeepSeek / GLM on Vast.ai

Rent a GPU box on Vast.ai and run reduced-refusal local models for the `vast` (DeepSeek V4.1
Flash, `127.0.0.1:18080`) and `vast-glm` (GLM 5.3, `127.0.0.1:18090`) T3 providers.
Controllers live in [`models/`](models/) (`vast/vastctl.py`,
`glm/glmctl.py`); the step-by-step English guide is
[`docs/vast-ai-local-models/README.md`](docs/vast-ai-local-models/README.md).
Needs `VAST_API_KEY` in a git-ignored `models/.env`.

## Layout

```
offensive-harness/
  README.md
  LICENSE
  .gitignore
  docs/t3-harnesses/          # Grok / Sol 5.6 / OpenRouter setup notes + example provider JSON
  docs/vast-ai-local-models/  # Vast.ai + DeepSeek / GLM guide
  harnesses/
    grok/                     # grok-harness launcher + ensure-harness.sh
    chatgpt/                  # Codex / gpt-5.6-sol wrapper docs (no system binaries)
    openrouter/               # pi-openrouter launcher
  models/                     # Vast.ai controllers: vast/ (DeepSeek), glm/ (GLM 5.3), deepseek-image/
  t3-code/
    README.md
    models.json               # local/Vast provider definitions
    pi-vast                   # Pi launcher for vast / vast-glm providers
    install*.py               # T3 / GLM / tunnel installers
    burp-mcp-bridge.py        # Burp <-> MCP bridge
    harness-maintenance/      # maintain.py, adapters/, runtime/, tests/; skills/ links to shared/skills
    codex-skills/             # Codex-side skill links (pentest-ops-brain)
  shared/
    AGENTS.md                 # canonical T3 workspace router
    skills/                   # canonical pentest-ops-brain + offensive-* pack
  skills/
    pentest-ops-brain/        # symlink to shared/skills/pentest-ops-brain
  scripts/
    init-engagement.sh        # create runs/<id>/ with canonical AGENTS.md and local state
  examples/
    AGENTS.md                         # symlink to shared/AGENTS.md
    provider-instances.example.json   # sanitized T3 providers, placeholder paths
```

## Quick start

1. Clone this repo onto a lab workstation.
2. Register T3 Code providers from `examples/provider-instances.example.json`
   (merge into `~/.t3/userdata/settings.json`), replacing `/ABS/PATH/TO/...` placeholders.
3. **Grok:** install the HexStrike tree, drop `harnesses/grok/grok-harness` +
   `ensure-harness.sh` into it (so `.venv` and `scripts/` resolve), select **Grok Build**.
4. **ChatGPT / Sol 5.6:** enable the Codex provider with model `gpt-5.6-sol`
   (see `harnesses/chatgpt/README.md`).
5. **OpenRouter:** `npm install` the Pi runtime next to `pi-openrouter`,
   set `OPENROUTER_API_KEY`, select **OpenRouter**.
6. Install the canonical skill pack from `shared/skills/` (`pentest-ops-brain` and `offensive-*`).
   Legacy paths `skills/pentest-ops-brain` and `t3-code/harness-maintenance/skills` resolve there.
7. For an engagement or lab workspace opened in T3 Code, run
   `scripts/init-engagement.sh <engagement-id> --scope <target>` or copy
   [`shared/AGENTS.md`](shared/AGENTS.md) (also available as [`examples/AGENTS.md`](examples/AGENTS.md))
   into that workspace as `AGENTS.md` so the agent loads `pentest-ops-brain` without a manual
   `/pentest-ops-brain` invoke. Engagement artifacts stay in git-ignored `runs/`.

## Author

Maintained by [persecurity](https://github.com/persecurity).

## License

This project is licensed under the [MIT License](LICENSE).

