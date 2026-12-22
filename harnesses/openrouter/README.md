# OpenRouter harness (T3 `pi` driver)

- **Launcher:** `pi-openrouter` (in this directory).
- **Runtime:** the launcher execs `runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`
  relative to its own location. Create a `runtime/` dir next to `pi-openrouter` and
  `npm install @earendil-works/pi-coding-agent` (the `node_modules/` tree is gitignored).
- **State dir:** `PI_CODING_AGENT_DIR` (default `~/.t3/userdata/pi-openrouter`, mode `700`).
- **Secret:** export `OPENROUTER_API_KEY` in the provider environment — never commit it.
- **Readiness:** preflight runs by default when `$HEXSTRIKE_ROOT/ensure-harness.sh` is present.
  `HARNESS_ENSURE_SCRIPT` overrides that path. `HARNESS_ENSURE=0` skips the check.
  `--version`, `--help`, `--list-models`, and `mcp` skip preflight. Diagnostics go to stderr.
- **Shared prompt/skills:** the launcher exports `HARNESS_AGENTS_MD` and `HARNESS_SKILLS_DIR`
  from the canonical `shared/` tree when it still lives in this repository.
- **Adapter:** [`../../t3-code/harness-maintenance/adapters/pi-runtime.md`](../../t3-code/harness-maintenance/adapters/pi-runtime.md)
