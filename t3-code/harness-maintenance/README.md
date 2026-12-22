# T3 Code harness maintenance

This directory keeps service configuration and the shared skill for Grok, Pi, and Codex.
Backend model choices stay as they are.

| Role | Model |
| --- | --- |
| HexStrike analysis | `openrouter/deepseek/deepseek-v4.1-flash-1017` |
| Strix | `openrouter/z-ai/glm-5.3-flash` |
| Graphiti | `z-ai/glm-5.3-flash` |
| Embeddings | `bge-m3:567m` |

The `.env` file in the HexStrike checkout remains the source of model settings and secrets.
The installer does not change that file.
The installer syncs client MCP addresses from the non-secret settings in that file.
Environment variables take precedence over `.env`.

Set `HEXSTRIKE_ROOT` to the HexStrike checkout (the directory that contains `.env`
and `start-hexstrike.sh`) before `maintain.py install`, `report`, or `metrics`.

## Install

1. Finish active tasks before restarting services.
2. Run the installer from this directory.

```sh
export HEXSTRIKE_ROOT=/ABS/PATH/TO/hexstrike-ai
python3 maintain.py install
```

The installer checks file versions before replacing them.
`baseline.json` records the hashes that are safe to replace: the original
upstream files, files written by earlier `maintain.py install` runs, and
`null` for files that did not exist yet. Each entry may be a single hash,
`null`, or a list of those values. A live file is also accepted when it
already matches the current runtime copy.
If a live file matches none of those hashes, install stops, lists every
mismatched path, and leaves the checkout unchanged.
Pass `--force` to continue after unrecognized local edits:

```sh
python3 maintain.py install --force
```

`--force` still copies every overwritten file into
`.harness-backups/maintenance-<time>` before replacement and reports the
paths it overwrote. The installer never modifies `.env`.
It keeps earlier files and a database copy in `.harness-backups/maintenance-<time>`
inside `HEXSTRIKE_ROOT`.
The backup manifest records the original paths and links.

The installer then syncs MCP endpoints in existing client configs:
Pi `mcp.json`, `~/.grok/config.toml`, and `~/.codex/config.toml`.
Pi defaults to `t3-code/agent/mcp.json`. Set `PI_MCP_JSON` or pass
`--pi-mcp-json` when that file lives somewhere else:

```sh
export PI_MCP_JSON=/ABS/PATH/TO/mcp.json
python3 maintain.py install
```

A missing default `mcp.json`, `~/.grok/config.toml`, or `~/.codex/config.toml`
is skipped. Install continues, and the JSON summary lists
`updated_mcp_configs` and `skipped_mcp_configs`.
If `PI_MCP_JSON` or `--pi-mcp-json` names a file that does not exist,
install stops before copying runtime files. That override is treated as a
required path, so a typo does not silently skip the Pi update.

3. Check configuration and services.

```sh
python3 maintain.py report
```

4. Check the MCP protocol.

```sh
ROOT="${HEXSTRIKE_ROOT:-/ABS/PATH/TO/hexstrike-ai}"
"$ROOT/ensure-harness.sh" --status-exit-code
```

5. Start a new chat so the agent picks up the instructions.

## Services

The persistent user units are `t3-hexstrike-api.service` and `t3-graphiti-mcp.service`.
They start with the user service manager and restart after a failure.
The launcher checks dependencies without starting extra service processes.
Pi Vast sessions run `$HEXSTRIKE_ROOT/ensure-harness.sh` by default.
`HARNESS_ENSURE_SCRIPT` overrides that path. `HARNESS_ENSURE=0` skips the check.
Exit code `10` means HexStrike is up and Graphiti is not.
Exit code `1` means HexStrike is not available.
Launcher diagnostics go to stderr.

1. Read service status.

```sh
systemctl --user status t3-hexstrike-api t3-graphiti-mcp
```

2. Read service logs.

```sh
journalctl --user -u t3-hexstrike-api -u t3-graphiti-mcp -n 40
```

## Shared skill

`shared/skills/pentest-ops-brain/` is the canonical copy.
`shared-skill/` is a compatibility symlink to that directory.
Grok, Pi, and Codex use links to those files.
`adapters/` holds tool-discovery notes for each agent.
The shared instructions keep the existing scope, evidence, and approval rules.
The memory validator checks group, sources, and common secret shapes.
The validator does not send data to Graphiti and does not confirm that a fact is true.
The local queue rejects duplicate JSON keys and common secrets before a write.
Direct Graphiti calls still have to follow the skill instructions.

## `offensive-*` skills

The canonical offensive skill pack lives in `shared/skills/`.
`skills/` in this directory is a compatibility symlink to that pack.
The repository stores ordinary files. A clone does not depend on a skill
directory from another machine.
`skills/offensive-cves/SKILL.md` is the dependency source for `pentest-ops-brain`.
The installer needs Python 3.9 or newer and a system that supports symbolic links.

1. Clone the repo on the workstation.
2. Move to the repository root.
3. Review the install plan.

```sh
python3 t3-code/harness-maintenance/install-skills.py --dry-run
```

The installer keeps replaced directories in
`.skill-install-backups/<skill-dir>/<time>-<id>/` next to the skill directory.
The copies stay outside the skill directory, so agents do not discover old instructions.
Move a copy back to the original path if you want the previous directory and its links.

4. Install the skills.

```sh
python3 t3-code/harness-maintenance/install-skills.py
```

The installer creates ordinary directories with relative links to files in this repo.
That layout works with automatic discovery in Grok, Pi, and Codex.
A later run skips links that are already correct.
The installer does not start services or models.

| Agent | Default skill directory |
| --- | --- |
| Grok | `~/.grok/skills` |
| Codex | `$CODEX_HOME/skills` or `~/.codex/skills` |
| Pi | `$PI_CODING_AGENT_DIR/skills` or `~/.pi/agent/skills` |
| Pi — T3 Vast | `t3-code/agent/skills` relative to the clone |
| Pi — T3 OpenRouter | `~/.t3/userdata/pi-openrouter/skills` |

5. Start new agent sessions.
6. Run the installer again after moving the clone or changing the skill set.

`--grok-skills` and `--codex-skills` replace the matching target directories.
`--pi-skills` replaces the default Pi directories; repeat it for several directories.
`--home` points at another home directory and skips `CODEX_HOME` and `PI_CODING_AGENT_DIR`.
The installer keeps existing MCP config and skills other than `offensive-*`.

```sh
python3 t3-code/harness-maintenance/install-skills.py \
  --pi-skills /path/to/pi/skills \
  --pi-skills /another/path/to/pi/skills
```

## Model register

The `llm_calls` table keeps time, tokens, model, and workspace-analysis status.
`llm_call_metadata` adds the model the provider returned, cost, and text-validation result.
The code keeps existing rows and the database version number.
A missing cost means an unknown cost, not zero.
Text validation does not confirm that the analysis is correct.
A provider alias does not pin a model version.

1. Read aggregate statistics.

```sh
python3 maintain.py metrics
```

Statistics cover HexStrike workspace analysis.
They do not cover Grok, Codex, Graphiti, or Strix's own calls.
Strix keeps its existing budget and billing-evidence register.
This package does not add a global cost counter for every provider.

## Tests

Tests use local fixtures and stub model responses.
Tests do not run scans or models.

1. Run the maintenance tests.

```sh
python3 -m unittest discover -s tests -v
```

These tests also check canonical `shared/` wiring, `pi-openrouter` preflight, and `scripts/init-engagement.sh`.

2. Run workspace, harness, and model-register tests inside the HexStrike environment.

```sh
"$ROOT/.venv/bin/python" -m unittest discover -s "$ROOT/tests" -p 'test_workspace.py' -q
"$ROOT/.venv/bin/python" -m unittest discover -s "$ROOT/tests" -p 'test_harness*.py' -q
"$ROOT/.venv/bin/python" -m unittest discover -s "$ROOT/tests" -p 'test_model_accounting.py' -q
```
