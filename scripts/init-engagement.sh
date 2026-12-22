#!/usr/bin/env bash
# Create a T3 Code engagement workspace with the canonical AGENTS.md and local state.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENGAGEMENT_PY="${ENGAGEMENT_PY:-$ROOT/t3-code/harness-maintenance/runtime/scripts/engagement.py}"
RUNS_ROOT="${RUNS_ROOT:-$ROOT/runs}"
CANONICAL_AGENTS="$ROOT/shared/AGENTS.md"

usage() {
  cat <<'EOF'
Usage: scripts/init-engagement.sh <engagement-id> --scope <target> [--scope <target> ...]

Creates runs/<engagement-id>/, links the canonical shared AGENTS.md, initializes
engagement.py state, and prints the workspace path for T3 Code.
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" || $# -lt 1 ]]; then
  usage
  exit 2
fi

ENGAGEMENT_ID="$1"
shift

if [[ ! "$ENGAGEMENT_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$ ]]; then
  echo "engagement-id must be 1-100 letters, digits, underscores or hyphens" >&2
  exit 2
fi

scopes=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --scope)
      [[ $# -ge 2 ]] || { echo "--scope requires a value" >&2; exit 2; }
      [[ "$2" =~ [^[:space:]] ]] || { echo "scope cannot be empty" >&2; exit 2; }
      scopes+=("$2")
      shift 2
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [[ ${#scopes[@]} -eq 0 ]]; then
  echo "at least one --scope is required" >&2
  exit 2
fi

if [[ ! -f "$CANONICAL_AGENTS" ]]; then
  echo "canonical shared/AGENTS.md is missing" >&2
  exit 1
fi
if [[ ! -f "$ENGAGEMENT_PY" ]]; then
  echo "engagement.py is missing: $ENGAGEMENT_PY" >&2
  exit 1
fi

workspace="$RUNS_ROOT/$ENGAGEMENT_ID"
mkdir -p -m 700 -- "$RUNS_ROOT"
mkdir -m 700 -- "$workspace"

init_args=(python3 "$ENGAGEMENT_PY" --db "$workspace/engagement.sqlite" init --id "$ENGAGEMENT_ID")
for scope in "${scopes[@]}"; do
  init_args+=(--scope "$scope")
done
"${init_args[@]}" >/dev/null
ln -sT -- "$CANONICAL_AGENTS" "$workspace/AGENTS.md"

printf '%s\n' "$workspace"
