# Offensive Harness

AI coding-agent harnesses for **authorized security testing and labs**.

This repository packages three T3 Code operator harnesses (Grok, ChatGPT / Sol 5.6, OpenRouter),
the shared T3 maintenance tooling, and the offensive skill packs used for AI-assisted
pentest coaching with HexStrike / Strix style workflows.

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
| **OpenRouter** | `pi` | multi-model | `harnesses/openrouter/pi-openrouter` | Pi agent via OpenRouter gateway; needs `OPENROUTER_API_KEY` |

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
    harness-maintenance/      # maintain.py, adapters/, runtime/, tests/, skills/ (offensive-* pack)
    codex-skills/             # Codex-side skill links (pentest-ops-brain)
  skills/
    pentest-ops-brain/        # HITL pentest operations coach skill
  examples/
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
6. Load skills from `skills/` and `t3-code/harness-maintenance/skills/` as needed.

## Secrets

No secrets live in this repo. Ignored by git (see `.gitignore`): `.env` / `*.env`
(except `*.env.example`), private-key filenames, `.aws/`, `.codex/`, `.agents/`,
`agent/` runtime, `.run/`, `.instance*`, `*.sqlite`, `known_hosts`, and `node_modules/`.

Never add real API keys (`OPENROUTER_API_KEY`, `LLAMA_API_KEY`, `VAST_API_KEY`, Grok/xAI tokens),
session databases, or customer evidence. Example env templates (`*.env.example`) use
`REPLACE_ME` / empty values only.

## Author

Maintained by [persecurity](https://github.com/persecurity).

## License

This repository does **not** include a `LICENSE` file. Until the maintainer adds one,
no open-source license is granted and default copyright applies. Do not treat the
missing license as permission to reuse the code. The maintainer still needs to choose
a license before (or when) the repository is made public.
