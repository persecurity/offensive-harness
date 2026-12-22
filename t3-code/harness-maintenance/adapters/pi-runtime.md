# T3 runtime and state

This copy supports the shared Pi agent for DeepSeek, GLM, and Kimi K3.1 Pro (OpenRouter) in T3 Code.
Use `/skill:pentest-ops-brain` to load the skill explicitly.

## Dependency checks

1. Define the harness path and command helper in each new shell.

```bash
ROOT="${HEXSTRIKE_ROOT:-/ABS/PATH/TO/hexstrike-ai}"
eng() { python3 "$ROOT/scripts/engagement.py" "$@"; }
"$ROOT/ensure-harness.sh" --status-exit-code
```

If the file exists, `pi-vast` checks `$HEXSTRIKE_ROOT/ensure-harness.sh` before each session.
`HARNESS_ENSURE_SCRIPT` overrides the path. `HARNESS_ENSURE=0` skips the check.

The preflight retries once. Exit `0` means ready; `10` means HexStrike is available without Graphiti; `1` means a required component failed.
The T3 launcher accepts `10` with `HARNESS_GRAPHITI_UNAVAILABLE=1`.
`pi-openrouter` runs `$HEXSTRIKE_ROOT/ensure-harness.sh` before each new session when that file is present.
`HARNESS_ENSURE_SCRIPT` overrides the path. `HARNESS_ENSURE=0` skips the check.
Without `--status-exit-code`, degraded readiness also returns `0` with a SessionStart warning.

2. Discover `hexstrike-ai` and `graphiti-memory` through Pi `tool_search`.
3. Invoke the discovered tools directly with their returned names and schemas.
4. Check available Graphiti through `get_status`.
5. Retry a failed session check once per check cycle within the recovery limits in `SKILL.md`.
6. Report each dependency separately.
7. Continue only steps whose dependencies are available.

HTTP `/health` and a separate preflight client do not prove that the agent's MCP connection works.
Do not repeat repairs indefinitely. Missing Graphiti does not block local state or tests.

## Engagement

1. Create a new engagement for each new test.

```bash
eng init --scope '<host-or-URL>'
```

Repeat `--scope` for additional authorized targets.

2. Preserve the returned `id` as `ID` and retain `group_id`.
3. Show the ID, group, scope, exclusions, and unavailable dependencies.
4. Initialize the graph when the database is available.

```bash
"$ROOT/graphiti-query.sh" --engagement "$ID" init
eng checkpoint --engagement "$ID" --phase recon --next-step '<next-step>'
```

A new engagement uses a separate graph, even for the same host.
Explicit reuse of a legacy graph uses `eng init --scope '<scope>' --group '<legacy-group>'`.
Do not import host memory automatically or use the obsolete `init <host>` form.

5. Resume an existing engagement through its explicit ID.

```bash
eng status --engagement "$ID"
```

6. Review its budget and available graph facts before continuation.

`$ROOT/.run/engagements.sqlite` is the state source. `scope_json` records scope but does not restrict traffic.

## Checkpoints and findings

1. Save the current phase and next step before extended work or context compaction.
2. Record each result with its evidence references.

```bash
eng checkpoint --engagement "$ID" --phase validation --next-step '<next-step>'
eng record --engagement "$ID" --finding '<F-ID>' --hypothesis '<description>' --status observed --evidence '<path>'
eng host --engagement "$ID" add --id '<host-id>' --address '<ip-or-hostname>'
eng credential --engagement "$ID" add --id '<cred-id>' --username '<user>' --secret-type password --secret-stdin < "$SECRET_FILE"
eng tunnel --engagement "$ID" add --id '<tunnel-id>' --tool ssh --status active
eng export --engagement "$ID" --format md --output report.md
```

Use a private file for `SECRET_FILE`. SQLite stores the secret locally. Graphiti queue/outbox events and Markdown export redact `secret_value`.

Valid phases are `recon`, `validation`, `reporting`, `complete`, and `paused`.
Use the status definitions in `SKILL.md`. Both `reproduced` and `confirmed` require evidence.

## Graphiti

1. Check the discovered tool schema before each new operation type.
2. Use `group_ids: [group_id]` for `search_nodes` and `search_memory_facts`.
3. Use `group_id` for `add_memory` and `add_triplet`.

Never use the default `hexstrike` group.
Local queries do not require a model and do not create a graph:

```bash
"$ROOT/graphiti-query.sh" --engagement "$ID" search '<phrase>'
"$ROOT/graphiti-query.sh" --engagement "$ID" host
"$ROOT/graphiti-query.sh" --engagement "$ID" facts '<phrase>'
```

Use `--limit 50 --offset 50` for pagination when needed.

## Deferred synchronization

1. Save findings and evidence locally when Graphiti is unavailable.
2. Prepare redacted MCP arguments in a JSON file.
3. Queue the operation.

```bash
eng queue --engagement "$ID" --tool add_memory --arguments-file '<file.json>'
eng outbox --engagement "$ID"
```

The queue also supports `add_triplet`, validates the group, and removes local duplicates.

4. Submit queued operations when MCP becomes available.
5. Acknowledge an item only after a successful MCP call.

```bash
eng ack --engagement "$ID" --item '<number>'
```

Graph ingestion is asynchronous. A successful call does not prove that the fact is already searchable.

6. Check the graph before retrying an operation whose submission succeeded but acknowledgement failed.
7. Preserve an unresolved item when its delivery status remains uncertain.
