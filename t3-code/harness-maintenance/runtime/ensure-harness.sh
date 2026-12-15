#!/usr/bin/env bash
# Default: available (including degraded) = 0, required component failure = 1.
# --status-exit-code: distinguish degraded mode with exit 10 for the launcher.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$ROOT/.run"
exec 9>"$ROOT/.run/harness-start.lock"
flock -w 240 9 || { echo "Harness startup lock timed out" >&2; exit 1; }

check_component() {
  local component="$1" attempt
  for attempt in 1 2; do
    if "$ROOT/.venv/bin/python" "$ROOT/scripts/check-harness-mcp.py" --component "$component" 9>&-; then
      return 0
    fi
    echo "$component readiness failed (attempt $attempt/2)" >&2
  done
  return 1
}

# Check independently: a Graphiti failure must not hide HexStrike's readiness.
if ! check_component hexstrike; then
  echo "Harness unavailable: HexStrike failed readiness" >&2
  exit 1
fi
if ! check_component graphiti; then
  echo "Harness degraded: HexStrike ready; Graphiti unavailable. Use local engagement state/outbox." >&2
  if [[ "${1:-}" == "--status-exit-code" ]]; then exit 10; fi
  exit 0
fi
echo "Harness ready: HexStrike and Graphiti MCP verified"
