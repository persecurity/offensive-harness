#!/usr/bin/env bash
# Local lifecycle wrapper for dreadnode/ares (orchestrator + Red Team workers).
# CLI flags and env vars below are verified against dreadnode/ares source:
#   ares orchestrator              (no extra flags; env-driven)
#   ares worker                    (role via ARES_WORKER_ROLE / ARES_ROLE)
#   ares config validate --config  (also ARES_CONFIG)
#   ares --redis-url / ARES_REDIS_URL
#   ares --env-file
#   ares ops submit|inject-credential|loot|report
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ARES_DIR="${ARES_DIR:-$ROOT/ares}"
ARES_CONFIG="${ARES_CONFIG:-$ARES_DIR/ares.local.yaml}"
ARES_ENV_FILE="${ARES_ENV_FILE:-$ARES_DIR/.env}"
ARES_ENV_EXAMPLE="${ARES_ENV_EXAMPLE:-$ARES_DIR/.env.example}"
ARES_COMPOSE_FILE="${ARES_COMPOSE_FILE:-$ARES_DIR/docker-compose.yml}"
ARES_RUNTIME_DIR="${ARES_RUNTIME_DIR:-$ARES_DIR/runtime}"
ARES_BIN="${ARES_BIN:-ares}"
ARES_REDIS_URL="${ARES_REDIS_URL:-redis://127.0.0.1:6379/0}"
ARES_SKIP_DOCKER="${ARES_SKIP_DOCKER:-0}"

# Seven Red Team worker roles from ares config validate expected_roles
# (orchestrator is a separate process, not a worker role).
RED_ROLES=(recon credential_access cracker acl privesc lateral coercion)

usage() {
  cat <<'EOF'
Usage: scripts/ares-swarm.sh [--help] <command> [args]

Commands:
  doctor                         Check ares binary, config, Redis, .env, AD tools
  start [--roles <csv|all>] [--dry-run]
                                 Validate roles, ensure Redis, launch orchestrator
                                 and selected workers (PID files under ares/runtime)
  stop                           Stop tracked orchestrator/worker PIDs
  status                         Redis health plus running/stopped PIDs
  submit [args...]               Pass-through: ares ops submit ...
  inject-credential [args...]    Pass-through: ares ops inject-credential ...
  loot [args...]                 Pass-through: ares ops loot ...
  report [args...]               Pass-through: ares ops report ...

Environment:
  ARES_BIN, ARES_CONFIG, ARES_REDIS_URL, ARES_ENV_FILE, ARES_RUNTIME_DIR,
  ARES_COMPOSE_FILE, ARES_SKIP_DOCKER=1 (do not start docker compose)

Red Team worker roles: recon,credential_access,cracker,acl,privesc,lateral,coercion
EOF
}

load_env_file() {
  local file="$1"
  [[ -f "$file" ]] || return 0
  local line key value
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    [[ "$line" == export\ * ]] && line="${line#export }"
    key="${line%%=*}"
    value="${line#*=}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    value="${value%\"}"
    value="${value#\"}"
    value="${value%\'}"
    value="${value#\'}"
    printf -v "$key" '%s' "$value"
    export "$key"
  done < "$file"
}

load_env() {
  load_env_file "$ARES_ENV_FILE"
  ARES_CONFIG="${ARES_CONFIG:-$ARES_DIR/ares.local.yaml}"
  ARES_BIN="${ARES_BIN:-ares}"
  ARES_REDIS_URL="${ARES_REDIS_URL:-redis://127.0.0.1:6379/0}"
  ARES_RUNTIME_DIR="${ARES_RUNTIME_DIR:-$ARES_DIR/runtime}"
}

resolve_ares_bin() {
  if [[ "$ARES_BIN" == /* ]]; then
    [[ -x "$ARES_BIN" ]] && { printf '%s\n' "$ARES_BIN"; return 0; }
    return 1
  fi
  if [[ -x "$ARES_BIN" ]]; then
    printf '%s\n' "$(cd -- "$(dirname -- "$ARES_BIN")" && pwd)/$(basename -- "$ARES_BIN")"
    return 0
  fi
  command -v "$ARES_BIN" 2>/dev/null || return 1
}

ares_cmd() {
  local bin
  bin="$(resolve_ares_bin)" || {
    echo "ares binary not found: $ARES_BIN" >&2
    return 127
  }
  local extra=()
  [[ -n "${ARES_REDIS_URL:-}" ]] && extra+=(--redis-url "$ARES_REDIS_URL")
  [[ -f "$ARES_ENV_FILE" ]] && extra+=(--env-file "$ARES_ENV_FILE")
  "$bin" "${extra[@]}" "$@"
}

parse_redis_host_port() {
  local url="${1:-redis://127.0.0.1:6379/0}"
  url="${url#redis://}"
  url="${url#rediss://}"
  if [[ "$url" == *@* ]]; then
    url="${url#*@}"
  fi
  local hostport="${url%%/*}"
  REDIS_HOST="${hostport%%:*}"
  local rest="${hostport#*:}"
  if [[ "$rest" == "$hostport" ]]; then
    REDIS_PORT=6379
  else
    REDIS_PORT="$rest"
  fi
  [[ -n "$REDIS_HOST" ]] || REDIS_HOST=127.0.0.1
  [[ -n "$REDIS_PORT" ]] || REDIS_PORT=6379
}

redis_ping() {
  parse_redis_host_port "${ARES_REDIS_URL:-redis://127.0.0.1:6379/0}"
  if command -v redis-cli >/dev/null 2>&1; then
    redis-cli -h "$REDIS_HOST" -p "$REDIS_PORT" ping 2>/dev/null | grep -qx PONG
    return $?
  fi
  python3 - "$REDIS_HOST" "$REDIS_PORT" <<'PY'
import socket, sys
host, port = sys.argv[1], int(sys.argv[2])
payload = b"*1\r\n$4\r\nPING\r\n"
try:
    with socket.create_connection((host, port), timeout=2) as sock:
        sock.sendall(payload)
        data = sock.recv(64)
except OSError:
    sys.exit(1)
sys.exit(0 if data.startswith(b"+PONG") or b"PONG" in data else 1)
PY
}

ensure_runtime() {
  mkdir -p -- "$ARES_RUNTIME_DIR/logs" "$ARES_RUNTIME_DIR/pids"
}

pid_file() {
  printf '%s/pids/%s.pid' "$ARES_RUNTIME_DIR" "$1"
}

is_running_pid() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null
}

read_pid() {
  local file="$1"
  [[ -f "$file" ]] || return 1
  local pid
  pid="$(tr -d '[:space:]' < "$file")"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "$pid"
}

clean_stale_pid() {
  local name="$1"
  local file
  file="$(pid_file "$name")"
  local pid
  if pid="$(read_pid "$file" 2>/dev/null)"; then
    if is_running_pid "$pid"; then
      return 0
    fi
  fi
  rm -f -- "$file"
}

role_is_valid() {
  local candidate="$1"
  local role
  for role in "${RED_ROLES[@]}"; do
    [[ "$candidate" == "$role" ]] && return 0
  done
  return 1
}

parse_roles() {
  local spec="${1:-all}"
  SELECTED_ROLES=()
  if [[ "$spec" == "all" ]]; then
    SELECTED_ROLES=("${RED_ROLES[@]}")
    return 0
  fi
  local raw IFS=,
  # shellcheck disable=SC2206
  local parts=($spec)
  local item seen=""
  for item in "${parts[@]}"; do
    item="${item// /}"
    [[ -n "$item" ]] || continue
    if ! role_is_valid "$item"; then
      echo "invalid worker role: $item (expected: ${RED_ROLES[*]})" >&2
      return 2
    fi
    if [[ ",$seen," == *",$item,"* ]]; then
      continue
    fi
    seen="${seen:+$seen,}$item"
    SELECTED_ROLES+=("$item")
  done
  if [[ ${#SELECTED_ROLES[@]} -eq 0 ]]; then
    echo "no worker roles selected" >&2
    return 2
  fi
}

looks_placeholder() {
  local value="${1:-}"
  [[ -z "$value" ]] && return 0
  local upper
  upper="$(printf '%s' "$value" | tr '[:lower:]' '[:upper:]')"
  [[ "$upper" == *REPLACE_ME* || "$upper" == *PLACEHOLDER* || "$upper" == *YOUR_* || "$upper" == *CHANGEME* || "$upper" == *EXAMPLE* ]]
}

cmd_doctor() {
  load_env
  local failures=0 warnings=0
  echo "Ares AD swarm doctor"
  echo "  config: $ARES_CONFIG"
  echo "  env:    $ARES_ENV_FILE"
  echo "  redis:  $ARES_REDIS_URL"
  echo "  bin:    $ARES_BIN"

  local bin=""
  if bin="$(resolve_ares_bin)"; then
    echo "OK   ares binary: $bin"
  else
    echo "FAIL ares binary not found ($ARES_BIN). Build dreadnode/ares or set ARES_BIN."
    failures=$((failures + 1))
  fi

  if [[ -f "$ARES_CONFIG" ]]; then
    echo "OK   config file present"
    if [[ -n "$bin" ]]; then
      if ARES_CONFIG="$ARES_CONFIG" "$bin" config validate --config "$ARES_CONFIG"; then
        echo "OK   ares config validate"
      else
        echo "FAIL ares config validate"
        failures=$((failures + 1))
      fi
    fi
  else
    echo "FAIL missing $ARES_CONFIG"
    failures=$((failures + 1))
  fi

  if redis_ping; then
    echo "OK   Redis PONG at ${REDIS_HOST}:${REDIS_PORT}"
  else
    echo "FAIL Redis not reachable at ${REDIS_HOST:-?}:${REDIS_PORT:-?}"
    failures=$((failures + 1))
  fi

  if [[ -f "$ARES_ENV_FILE" ]]; then
    echo "OK   .env present"
    local key val
    for key in OPENAI_API_KEY ANTHROPIC_API_KEY; do
      val="${!key:-}"
      if looks_placeholder "$val"; then
        echo "WARN $key is missing or still a placeholder"
        warnings=$((warnings + 1))
      fi
    done
  else
    echo "WARN $ARES_ENV_FILE missing (copy $ARES_ENV_EXAMPLE)"
    warnings=$((warnings + 1))
  fi

  local tool
  local tools=(nmap ldapsearch hashcat responder nxc netexec crackmapexec bloodhound-python certipy-ad secretsdump.py ntlmrelayx.py)
  local found=0 missing=()
  for tool in "${tools[@]}"; do
    if command -v "$tool" >/dev/null 2>&1; then
      found=$((found + 1))
    else
      missing+=("$tool")
    fi
  done
  echo "INFO AD tools in PATH: $found/${#tools[@]}"
  if [[ ${#missing[@]} -gt 0 ]]; then
    echo "WARN missing tools: ${missing[*]}"
    warnings=$((warnings + 1))
  fi

  echo "doctor: $failures failure(s), $warnings warning(s)"
  [[ "$failures" -eq 0 ]]
}

ensure_redis() {
  if redis_ping; then
    echo "Redis already up at ${REDIS_HOST}:${REDIS_PORT}"
    return 0
  fi
  if [[ "$ARES_SKIP_DOCKER" == "1" ]]; then
    echo "Redis not reachable and ARES_SKIP_DOCKER=1" >&2
    return 1
  fi
  if ! command -v docker >/dev/null 2>&1; then
    echo "Redis not reachable and docker is not available" >&2
    return 1
  fi
  echo "Starting Redis via docker compose ($ARES_COMPOSE_FILE)"
  docker compose -f "$ARES_COMPOSE_FILE" up -d
  local i
  for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if redis_ping; then
      echo "Redis ready at ${REDIS_HOST}:${REDIS_PORT}"
      return 0
    fi
    sleep 1
  done
  echo "Redis did not become ready" >&2
  return 1
}

launch_process() {
  local name="$1"
  shift
  ensure_runtime
  clean_stale_pid "$name"
  local pf logf
  pf="$(pid_file "$name")"
  logf="$ARES_RUNTIME_DIR/logs/${name}.log"
  if [[ -f "$pf" ]] && is_running_pid "$(read_pid "$pf")"; then
    echo "already running: $name pid=$(read_pid "$pf")"
    return 0
  fi
  nohup "$@" >>"$logf" 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" >"$pf"
  sleep 0.1
  if ! is_running_pid "$pid"; then
    echo "failed to start $name (see $logf)" >&2
    rm -f -- "$pf"
    return 1
  fi
  echo "started $name pid=$pid log=$logf"
}

cmd_start() {
  load_env
  local roles_spec="all"
  local dry_run=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --roles)
        [[ $# -ge 2 ]] || { echo "--roles requires a value" >&2; return 2; }
        roles_spec="$2"
        shift 2
        ;;
      --dry-run)
        dry_run=1
        shift
        ;;
      *)
        echo "unknown start argument: $1" >&2
        usage >&2
        return 2
        ;;
    esac
  done
  parse_roles "$roles_spec"

  local bin
  bin="$(resolve_ares_bin)" || {
    echo "ares binary not found: $ARES_BIN" >&2
    return 1
  }
  if [[ ! -f "$ARES_CONFIG" ]]; then
    echo "missing config: $ARES_CONFIG" >&2
    return 1
  fi

  echo "roles: ${SELECTED_ROLES[*]}"
  echo "bin:   $bin"
  echo "config:$ARES_CONFIG"
  echo "redis: $ARES_REDIS_URL"

  if [[ "$dry_run" -eq 1 ]]; then
    echo "DRY-RUN ares config validate --config $ARES_CONFIG"
    echo "DRY-RUN redis check $ARES_REDIS_URL"
    echo "DRY-RUN ARES_CONFIG=$ARES_CONFIG ARES_REDIS_URL=$ARES_REDIS_URL $bin orchestrator"
    local role
    for role in "${SELECTED_ROLES[@]}"; do
      echo "DRY-RUN ARES_WORKER_ROLE=$role ARES_REDIS_URL=$ARES_REDIS_URL $bin worker"
    done
    return 0
  fi

  ARES_CONFIG="$ARES_CONFIG" "$bin" config validate --config "$ARES_CONFIG"
  ensure_redis
  ensure_runtime

  export ARES_CONFIG ARES_REDIS_URL REDIS_URL="$ARES_REDIS_URL"
  launch_process orchestrator env ARES_CONFIG="$ARES_CONFIG" ARES_REDIS_URL="$ARES_REDIS_URL" REDIS_URL="$ARES_REDIS_URL" "$bin" orchestrator
  local role
  for role in "${SELECTED_ROLES[@]}"; do
    launch_process "worker-${role}" env ARES_CONFIG="$ARES_CONFIG" ARES_REDIS_URL="$ARES_REDIS_URL" REDIS_URL="$ARES_REDIS_URL" ARES_WORKER_ROLE="$role" "$bin" worker
  done
  cmd_status
}

cmd_stop() {
  load_env
  ensure_runtime
  local stopped=0 stale=0
  local file name pid
  shopt -s nullglob
  for file in "$ARES_RUNTIME_DIR"/pids/*.pid; do
    name="$(basename -- "$file" .pid)"
    if pid="$(read_pid "$file" 2>/dev/null)" && is_running_pid "$pid"; then
      kill "$pid" 2>/dev/null || true
      local i
      for i in 1 2 3 4 5 6 7 8 9 10; do
        is_running_pid "$pid" || break
        sleep 0.2
      done
      if is_running_pid "$pid"; then
        kill -9 "$pid" 2>/dev/null || true
      fi
      echo "stopped $name pid=$pid"
      stopped=$((stopped + 1))
    else
      echo "stale pid file: $name"
      stale=$((stale + 1))
    fi
    rm -f -- "$file"
  done
  shopt -u nullglob
  echo "stop: $stopped stopped, $stale stale pid file(s) removed"
}

cmd_status() {
  load_env
  ensure_runtime
  if redis_ping; then
    echo "Redis: up ${REDIS_HOST}:${REDIS_PORT}"
  else
    echo "Redis: down ${REDIS_HOST:-127.0.0.1}:${REDIS_PORT:-6379}"
  fi
  local names=("orchestrator")
  local role
  for role in "${RED_ROLES[@]}"; do
    names+=("worker-${role}")
  done
  local name file pid
  for name in "${names[@]}"; do
    file="$(pid_file "$name")"
    if pid="$(read_pid "$file" 2>/dev/null)" && is_running_pid "$pid"; then
      echo "$name: running pid=$pid"
    elif [[ -f "$file" ]]; then
      echo "$name: stale pid file"
    else
      echo "$name: stopped"
    fi
  done
}

cmd_passthrough() {
  load_env
  local sub="$1"
  shift
  ares_cmd ops "$sub" "$@"
}

main() {
  if [[ $# -eq 0 || "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
    usage
    return 0
  fi
  local cmd="$1"
  shift
  case "$cmd" in
    doctor) cmd_doctor "$@" ;;
    start) cmd_start "$@" ;;
    stop) cmd_stop "$@" ;;
    status) cmd_status "$@" ;;
    submit) cmd_passthrough submit "$@" ;;
    inject-credential) cmd_passthrough inject-credential "$@" ;;
    loot) cmd_passthrough loot "$@" ;;
    report) cmd_passthrough report "$@" ;;
    *)
      echo "unknown command: $cmd" >&2
      usage >&2
      return 2
      ;;
  esac
}

main "$@"
