# ChatGPT / Sol 5.6 harness (T3 `codex` driver)

This is a **thin wrapper / documentation only** — no binaries are vendored here.

- **Driver:** `codex`
- **Model slug:** `gpt-5.6-sol` (display name "GPT-5.6-Sol" / "Sol 5.6")
- **Binary:** the system ChatGPT/Codex binary, typically `/usr/lib/chatgpt/resources/codex`.
  Do **not** copy system binaries into this repo; reference the installed path.
- **Home:** `~/.codex` (keep out of git; contains auth/session state).

## Launch notes

Register the provider in T3 (`~/.t3/userdata/settings.json`) using
[`examples/provider-instances.example.json`](../../examples/provider-instances.example.json):

```jsonc
"codex": {
  "driver": "codex",
  "config": {
    "binaryPath": "/usr/lib/chatgpt/resources/codex",
    "homePath": "${HOME}/.codex",
    "customModels": [ { "slug": "gpt-5.6-sol", "name": "GPT-5.6-Sol" } ]
  }
}
```

Set the default selection to `instanceId: codex`, `model: gpt-5.6-sol`.

## Related

- Runtime adapter: [`../../t3-code/harness-maintenance/adapters/codex-runtime.md`](../../t3-code/harness-maintenance/adapters/codex-runtime.md)
- Codex skills: [`../../t3-code/codex-skills/`](../../t3-code/codex-skills/)
