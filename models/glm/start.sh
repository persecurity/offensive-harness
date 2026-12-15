#!/bin/bash
# Runs inside the Vast.ai container (image ghcr.io/ggml-org/llama.cpp:server-cuda-b11960).
# Downloads the pinned UD-IQ1_S GGUF (~217 GB, 6 shards) with curl, verifies size and
# sha256 of every shard, then serves llama-server on 127.0.0.1:8080 protected by
# LLAMA_API_KEY. The image has no Python, so the manifest is embedded below.
set -euo pipefail
: "${LLAMA_API_KEY:?LLAMA_API_KEY must be set}"
: "${MODEL_REVISION:?MODEL_REVISION must be set}"
REPO="${MODEL_REPO:-huihui-ai/Huihui-GLM-5.3-abliterated-GGUF}"
ROOT="${MODEL_ROOT:-/workspace/glm}"
BASE="https://huggingface.co/$REPO/resolve/$MODEL_REVISION/UD-IQ1_S"
mkdir -p "$ROOT"
cd "$ROOT"
# Prevent overlapping supervisors from writing the same partial files.
exec 9> .start.lock
flock -n 9 || { echo "[start] supervisor already running" >&2; exit 0; }
CHECK_INTERVAL="${DOWNLOAD_CHECK_INTERVAL:-30}"
STALL_TIMEOUT="${DOWNLOAD_STALL_TIMEOUT:-180}"
RETRY_DELAY="${DOWNLOAD_RETRY_DELAY:-15}"
MAX_ATTEMPTS="${DOWNLOAD_MAX_ATTEMPTS:-20}"
for value in "$CHECK_INTERVAL" "$STALL_TIMEOUT" "$RETRY_DELAY" "$MAX_ATTEMPTS"; do
  [[ "$value" =~ ^[1-9][0-9]*$ ]] || { echo "[start] invalid download watchdog setting" >&2; exit 1; }
done

# Watch actual file growth, not just process/network liveness. A stalled curl is
# terminated on its own; fetch resumes the partial file with -C -. Hashing runs
# outside this watchdog so a long verification cannot trigger a restart.
download() {
  local name=$1 size=$2 curl_pid monitor_pid rc=0
  curl -fsSL --connect-timeout 30 --speed-limit 1024 --speed-time 60 \
    --retry 5 --retry-all-errors --retry-delay 10 -C - -o "$name" "$BASE/$name" &
  curl_pid=$!
  (
    previous=$(stat -c %s "$name" 2>/dev/null || echo 0)
    last_progress=$SECONDS
    while kill -0 "$curl_pid" 2>/dev/null; do
      sleep "$CHECK_INTERVAL"
      kill -0 "$curl_pid" 2>/dev/null || exit 0
      current=$(stat -c %s "$name" 2>/dev/null || echo 0)
      if [ "$current" != "$previous" ]; then
        previous=$current
        last_progress=$SECONDS
      fi
      idle=$((SECONDS - last_progress))
      echo "[health] $name: $current/$size bytes, idle ${idle}s" >&2
      if [ "$idle" -ge "$STALL_TIMEOUT" ]; then
        echo "[health] $name: stalled; terminating curl to resume download" >&2
        kill -TERM "$curl_pid" 2>/dev/null || true
        exit 0
      fi
    done
  ) &
  monitor_pid=$!
  wait "$curl_pid" || rc=$?
  kill "$monitor_pid" 2>/dev/null || true
  wait "$monitor_pid" 2>/dev/null || true
  return "$rc"
}

# name size sha256 (revision d91866de, from the Hub API)
MANIFEST="\
GLM-5.3-UD-IQ1_S-00001-of-00006.gguf 9428704 8c12bb8678cb24861936a8ab2f0b27b0ee847b0f003b5ed0409b9b504e3d6df0
GLM-5.3-UD-IQ1_S-00002-of-00006.gguf 49968868928 2da82c4114c9168ff79105cf5830eb9c1825f89683a4583a07915e127c923088
GLM-5.3-UD-IQ1_S-00003-of-00006.gguf 49728982688 7c7d6cb3346a75c902ff203bdfeaf731ecbd0b9e42d7b35da53521f91cec0f00
GLM-5.3-UD-IQ1_S-00004-of-00006.gguf 49210788064 4f6f0688f731701dfae239541da643f31983ceb6d6d0ca23445cce3071c03a60
GLM-5.3-UD-IQ1_S-00005-of-00006.gguf 49471673632 a0a6f41785d1f0118f08459a77a04cb401eae685c98e9d1f635ce0d8d54c6913
GLM-5.3-UD-IQ1_S-00006-of-00006.gguf 18325623904 ee1b7b5c22e4b34e9bdcad6cb8504d3cb7052dba79eb3f7d0d09ff3c6af51e3d"

fetch() {  # name size sha256: download (resuming) until size matches, then hash once
  local name=$1 size=$2 sum=$3 try
  [ -f "$name.ok" ] && return 0
  for try in $(seq 1 "$MAX_ATTEMPTS"); do
    [ "$(stat -c %s "$name" 2>/dev/null || echo 0)" = "$size" ] && break
    echo "[start] $name: attempt $try" >&2
    download "$name" "$size" \
      || { echo "[start] $name: curl exit $?" >&2; sleep "$RETRY_DELAY"; }
  done
  [ "$(stat -c %s "$name" 2>/dev/null || echo 0)" = "$size" ] \
    || { echo "[start] $name: size mismatch" >&2; return 1; }
  echo "$sum  $name" | sha256sum -c --quiet - \
    || { echo "[start] $name: sha256 mismatch, deleting" >&2; rm -f "$name"; return 1; }
  touch "$name.ok"
  echo "[start] $name verified" >&2
}

pids=()
while read -r name size sum; do
  fetch "$name" "$size" "$sum" & pids+=($!)
done <<< "$MANIFEST"
fail=0
for p in "${pids[@]}"; do wait "$p" || fail=1; done
[ "$fail" = 0 ] || { echo "[start] download/verification failed" >&2; exit 1; }
echo "[start] all 6 GGUF shards verified" >&2

# The chat template falls back to reasoning effort "max" unless "low"/"high" is sent;
# "max" can spend the whole max_tokens budget thinking. Default to REASONING_DEFAULT;
# a request's own "reasoning_effort" still overrides it.
EFFORT="${REASONING_DEFAULT:-low}"
# Vast's SSH launcher replaces the image entrypoint; explicitly expose the
# bundled llama.cpp libraries even when the working directory is the model disk.
export LD_LIBRARY_PATH="/app${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
echo "[start] launching llama-server (ctx ${CTX_SIZE:-1048576}, reasoning default $EFFORT)" >&2
exec /app/llama-server \
  --model "$ROOT/GLM-5.3-UD-IQ1_S-00001-of-00006.gguf" \
  --host "${LLAMA_HOST:-127.0.0.1}" --port 8080 --api-key "$LLAMA_API_KEY" \
  --jinja --chat-template-kwargs "{\"reasoning_effort\":\"$EFFORT\"}" \
  --ctx-size "${CTX_SIZE:-1048576}" --parallel 1 --n-gpu-layers 999 \
  --alias glm-abliterated ${LLAMA_EXTRA_ARGS:-}
