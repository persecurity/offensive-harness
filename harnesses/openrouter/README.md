# OpenRouter harness (T3 `pi` driver)

- **Launcher:** `pi-openrouter` (in this directory).
- **Runtime:** the launcher execs `runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`
  relative to its own location. Create a `runtime/` dir next to `pi-openrouter` and
  `npm install @earendil-works/pi-coding-agent` (the `node_modules/` tree is gitignored).
- **State dir:** `PI_CODING_AGENT_DIR` (default `~/.t3/userdata/pi-openrouter`, mode `700`).
- **Secret:** export `OPENROUTER_API_KEY` in the provider environment — never commit it.
- **Adapter:** [`../../t3-code/harness-maintenance/adapters/pi-runtime.md`](../../t3-code/harness-maintenance/adapters/pi-runtime.md)
