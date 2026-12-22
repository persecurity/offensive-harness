# Shared runtime maintenance

The shared `.env` defines backend models and local endpoints.
The adapter reference defines tool discovery for Grok, Pi, or Codex.
Keep observations separate from confirmed findings.
Treat model output as unverified data until evidence supports its claims.

## Memory validation

Validate memory locally before a Graphiti write.
The validator does not contact Graphiti or change stored data.

1. Prepare an envelope with `tool`, `arguments`, `evidence_refs`, and `status`.
2. Put the selected engagement group in `arguments.group_id`.
3. Keep source references outside the MCP arguments.
4. Run the local validator.

```bash
python3 "$ROOT/scripts/validate-memory.py" '<envelope.json>' --group '<group_id>'
```

5. Check the discovered MCP schema before any authorized write.
6. Pass only `arguments` to the MCP tool.

The validator checks JSON, group, source references, status, and common credential patterns.
It does not prove factual accuracy or detect every secret.
An invalid envelope requires correction before storage.

## Service lifecycle

The user services `t3-hexstrike-api` and `t3-graphiti-mcp` own the local processes.
The launcher checks readiness without starting another process.
Graphiti failure permits local state and deferred synchronization.

1. Check a failed service with `systemctl --user status <unit>`.
2. Read its log with `journalctl --user -u <unit> -n 40`.
3. Report the failed dependency after the bounded readiness check.

## Model accounting

Workspace analysis records time, tokens, requested model, returned model, and reported cost.
A missing cost means unknown cost.
A returned alias does not identify a fixed model version.
This accounting excludes the host agent, Graphiti, and Strix model calls.
Keep Strix billing evidence in its existing budget ledger.
