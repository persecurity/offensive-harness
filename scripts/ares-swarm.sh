#!/usr/bin/env bash
# Local lifecycle wrapper for dreadnode/ares (orchestrator + Red Team workers).
# CLI flags and env vars below are verified against dreadnode/ares source:
#   ares orchestrator              (no extra flags; env-driven)
#   ares worker                    (role via ARES_WORKER_ROLE / ARES_ROLE)
#   ares config validate --config  (also ARES_CONFIG)
#   ares --redis-url / ARES_REDIS_URL
#   ares ops submit|inject-credential|loot|report
set -euo pipefail
umask 077

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ARES_DIR="${ARES_DIR:-$ROOT/ares}"
ARES_ENV_FILE="${ARES_ENV_FILE:-$ARES_DIR/.env}"
ARES_ENV_EXAMPLE="${ARES_ENV_EXAMPLE:-$ARES_DIR/.env.example}"
ARES_COMPOSE_FILE="${ARES_COMPOSE_FILE:-$ARES_DIR/docker-compose.yml}"
ARES_RUNTIME_DIR="${ARES_RUNTIME_DIR:-$ARES_DIR/runtime}"
ARES_BIN="${ARES_BIN:-ares}"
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
    [[ "$line" == *=* ]] || { echo "Invalid .env assignment" >&2; return 2; }
    key="${line%%=*}"
    value="${line#*=}"
    case "$key" in
      ARES_REDIS_URL|ARES_CONFIG|OPENAI_API_KEY|ANTHROPIC_API_KEY|OLLAMA_BASE_URL|\
      ARES_LLM_MODEL|ARES_MAX_CONCURRENT_TASKS|ARES_MAX_TASKS_PER_ROLE|\
      ARES_WORKER_MODE|ARES_NATS_URL|ARES_OPERATION_ID|ARES_TARGET_DOMAIN|ARES_TARGET_IPS) ;;
      *) echo "Unsupported .env key" >&2; return 2 ;;
    esac
    case "$value" in
      \"*\"|\'*\') value="${value:1:-1}" ;;
      \"*|\'*) echo "Unclosed .env quote" >&2; return 2 ;;
    esac
    if [[ ! -v "$key" ]]; then
      export "$key=$value"
    fi
  done < "$file"
}

load_env() {
  load_env_file "$ARES_ENV_FILE"
  ARES_CONFIG="${ARES_CONFIG:-$ARES_DIR/ares.local.yaml}"
  ARES_REDIS_URL="${ARES_REDIS_URL:-redis://127.0.0.1:6379/0}"
  if [[ ! "$ARES_REDIS_URL" =~ ^redis://127\.0\.0\.1:([1-9][0-9]{0,4})(/[0-9]+)?$ ]] ||
     (( BASH_REMATCH[1] > 65535 )); then
    echo "Expected a loopback Redis URL without credentials" >&2
    return 2
  fi
}

resolve_ares_bin() {
  if [[ "$ARES_BIN" == /* ]]; then
    [[ -x "$ARES_BIN" ]] && { printf '%s\n' "$ARES_BIN"; return 0; }
    return 1
  fi
  if [[ -f "$ARES_BIN" && -x "$ARES_BIN" ]]; then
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
  local dir
  for dir in "$ARES_RUNTIME_DIR" "$ARES_RUNTIME_DIR/logs" "$ARES_RUNTIME_DIR/pids"; do
    [[ ! -L "$dir" ]] || return 1
    mkdir -p -- "$dir"
    [[ -O "$dir" && "$(stat -c %a -- "$dir")" == 700 ]] || {
      echo "Runtime directories must be private and owned by this user" >&2
      return 1
    }
  done
}

lock_runtime() {
  exec 9< "$ARES_RUNTIME_DIR/pids"
  flock -n 9 || { echo "Runtime is busy" >&2; return 1; }
}

pid_file() {
  printf '%s/pids/%s.pid' "$ARES_RUNTIME_DIR" "$1"
}

guard_process() {
  local file="$2"
  [[ -f "$file" && ! -L "$file" && -O "$file" ]] || return 2
  python3 -I "$ROOT/scripts/guard_process.py" "$1" < "$file"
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
  local spec="$1"
  [[ -n "$spec" && "$spec" != *$'\n'* ]] || return 2
  SELECTED_ROLES=()
  if [[ "$spec" == "all" ]]; then
    SELECTED_ROLES=("${RED_ROLES[@]}")
    return 0
  fi
  local IFS=,
  local -a parts
  read -r -a parts <<< "$spec"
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
  docker compose --env-file /dev/null -f "$ARES_COMPOSE_FILE" up -d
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
  local pf logf pid token
  pf="$(pid_file "$name")"
  logf="$ARES_RUNTIME_DIR/logs/${name}.log"
  if [[ -e "$pf" || -L "$pf" ]]; then
    if pid="$(guard_process check "$pf")"; then
      echo "already running: $name pid=$pid"
      return 0
    fi
    echo "Refusing to overwrite an existing PID record" >&2
    return 1
  fi
  [[ ! -L "$logf" ]] || return 1
  token="$(python3 -I -c 'import secrets; print(secrets.token_hex(16))')"
  (set -C; : > "$pf") || return 1
  WRAPPER_INSTANCE="$token" nohup "$@" 9<&- >>"$logf" 2>&1 &
  pid=$!
  new_records+=("$pf")
  printf '%s %s\n' "$pid" "$token" >"$pf"
  sleep 0.1
  if ! guard_process check "$pf" >/dev/null; then
    echo "failed to verify $name (see $logf)" >&2
    return 1
  fi
  echo "started $name pid=$pid log=$logf"
}

remove_record() {
  local rc=0
  guard_process stop "$1" || rc=$?
  if (( rc != 0 && rc != 3 )); then
    echo "Cannot verify ownership or termination. Retained $1" >&2
    return 1
  fi
  rm -f -- "$1"
}

rollback_start() {
  local pf
  for pf in "${new_records[@]}"; do
    remove_record "$pf" || true
  done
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
  ensure_runtime
  lock_runtime
  ensure_redis

  export ARES_CONFIG ARES_REDIS_URL REDIS_URL="$ARES_REDIS_URL"
  new_records=()
  trap rollback_start EXIT
  trap 'exit 1' INT TERM HUP
  launch_process orchestrator env ARES_CONFIG="$ARES_CONFIG" ARES_REDIS_URL="$ARES_REDIS_URL" REDIS_URL="$ARES_REDIS_URL" "$bin" orchestrator
  local role
  for role in "${SELECTED_ROLES[@]}"; do
    launch_process "worker-${role}" env ARES_CONFIG="$ARES_CONFIG" ARES_REDIS_URL="$ARES_REDIS_URL" REDIS_URL="$ARES_REDIS_URL" ARES_WORKER_ROLE="$role" "$bin" worker
  done
  cmd_status
  trap - EXIT INT TERM HUP
}

cmd_stop() {
  ensure_runtime
  lock_runtime
  local file failed=0
  shopt -s nullglob
  for file in "$ARES_RUNTIME_DIR"/pids/*.pid; do
    remove_record "$file" || failed=1
  done
  return "$failed"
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
    if pid="$(guard_process check "$file")"; then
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
