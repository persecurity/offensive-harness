# DeepSeek from Vast.ai in T3 Code

Provider **DeepSeek — Vast.ai**, model **DeepSeek V4.1 Flash — Vast.ai**
(`vast/deepseek-local`). T3 Code uses the Pi 1.5.1 agent and the OpenAI Chat
Completions API at `http://127.0.0.1:18080/v1`.

The English rental and tunnel guide is
[`docs/vast-ai-local-models/README.md`](../docs/vast-ai-local-models/README.md).

## Use

1. The user service `deepseek-vast-tunnel.service` keeps the tunnel up.
   It starts at login and reconnects after SSH drops.
   Status: `systemctl --user status deepseek-vast-tunnel.service`.
   Restart: `systemctl --user restart deepseek-vast-tunnel.service`.
2. In T3 Code, select the **DeepSeek — Vast.ai** provider and the DeepSeek model.

The model context is 1048576 tokens and the reply limit is 393216 tokens,
including reasoning. It supports text and tools. Cost comes from GPU time
on Vast.ai; token prices in the Pi config are 0.

## Install or add again

Node.js >= 22.19 is required. From `t3-code`:

```sh
npm install --prefix runtime --ignore-scripts --no-audit --no-fund
chmod +x pi-vast
python3 install.py
python3 install-tunnel-service.py
```

`install.py` appends only the `vast` instance to
`~/.t3/userdata/settings.json`, keeps the other settings, and writes a backup
next to the file. T3 Code picks up the change on its own.

`install-tunnel-service.py` installs a unit in `~/.config/systemd/user/`.
The unit uses the instance already recorded in `models/vast/.instance`. It does
not rent or start a Vast instance. Restart the unit after the instance changes.
The unit sets `VAST_SSH_TRANSPORT=proxy` so it uses the Vast.ai SSH proxy.
The host's direct SSH port can reject a valid key.
Logs: `journalctl --user -u deepseek-vast-tunnel.service -n 30`.
Do not run a manual `vastctl.py tunnel` on the same ports at the same time.

The `pi-vast` launcher uses Node from `$NODE_BIN` or `PATH` and reads only
`LLAMA_API_KEY` from an existing `models/.env` (`VAST_ENV_FILE` overrides the path).
The key stays in the process environment and is not copied into the T3 Code config.
Pi sessions live in the git-ignored `agent/` directory.

Check the config without calling the model:

```sh
./pi-vast --version
./pi-vast --list-models vast
```

## MCP servers

The isolated Pi config lives in `agent/mcp.json`. It contains the `burp` and
`kali` servers. Check connections without calling the model:

```sh
./pi-vast mcp list
```

Burp uses `burp-mcp-bridge.py` and the interpreter from an existing environment
at `~/.local/share/mcp-kali-server/.venv/bin/python` (the `mcp` package). Burp Suite
with the MCP server enabled must be listening at `http://127.0.0.1:9876`.
The bridge handles Pi stdio init and the Burp SSE session separately and forwards
the tool list and tool calls. It replaces an older Java bridge that returned
`Server already initialized` for this connection.

After a config change, run `/reload` in Pi or start a new DeepSeek chat in T3 Code.

Pi's official T3 Code integration is documented at
https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-pi.md

## Harness for DeepSeek and GLM

Both models use the `pi-vast` launcher and `agent/mcp.json`.
The launcher checks HexStrike and Graphiti with the same `ensure-harness.sh` that Grok uses.
Preflight runs before each new session when that script is present.
By default the launcher uses `$HEXSTRIKE_ROOT/ensure-harness.sh`.
`maintain.py install` copies the script into the HexStrike tree, where it can find `.venv` and `scripts/`.
Set `HARNESS_ENSURE_SCRIPT` to override the path.
Set `HARNESS_ENSURE=0` to skip the check.
If HexStrike is not installed, or `ensure-harness.sh` is missing from the HexStrike tree, the launcher skips preflight.
`--version`, `--help`, `--list-models`, and `mcp` skip preflight.
Diagnostics go to stderr so the RPC protocol on stdout stays intact.

The user services `t3-hexstrike-api` and `t3-graphiti-mcp` keep the backend processes up.
Preflight checks MCP connections without starting extra service processes.
Grok, Pi, and Codex share one skill and have separate tool-discovery notes.
Configuration, statistics, and memory validation are described in
[harness maintenance](harness-maintenance/README.md).

When preflight runs, missing HexStrike blocks session start.
Missing Graphiti still starts the session with `HARNESS_GRAPHITI_UNAVAILABLE=1`.
In that mode the skill uses local state and a sync queue.

The skill lives in `agent/skills/pentest-ops-brain/`.
Its instructions use Pi tool names.

1. Start a new DeepSeek or GLM chat in T3 Code.
2. Type `/skill:pentest-ops-brain` to load the skill explicitly.
3. Provide the target and the test scope.

`/reload` refreshes the skill and MCP config in an existing Pi session.
A full launcher preflight needs a new session.

Launcher tests:

```sh
python3 -m unittest discover -s tests -v
```

Check connections without calling the model:

```sh
./pi-vast mcp list
```

An unavailable Burp server can still exit `1` when the harness connections are fine.
Check `hexstrike-ai` and `graphiti-memory` separately.

