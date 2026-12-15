#!/bin/bash
# Run on a candidate Vast host before committing to the full model download.
# Uses direct I/O on a disposable 1 GiB file; never drops host caches.
set -euo pipefail
ROOT="${MODEL_ROOT:-/workspace/glm}"
mkdir -p "$ROOT"
PROBE=$(mktemp -d "${ROOT%/*}/.glm-preflight.XXXXXX")
trap 'rm -rf -- "$PROBE"' EXIT
MIN_WRITE="${PREFLIGHT_MIN_WRITE_MBPS:-250}"
MIN_READ="${PREFLIGHT_MIN_READ_MBPS:-500}"
MIN_HF="${PREFLIGHT_MIN_HF_MBPS:-50}"
BYTES=1073741824
echo "[preflight] testing 1 GiB direct disk write/read" >&2
started=$(date +%s%N)
timeout 45 dd if=/dev/zero of="$PROBE/disk.bin" bs=8M count=128 \
  oflag=direct conv=fdatasync status=none
elapsed=$(( $(date +%s%N) - started ))
write=$(awk -v b="$BYTES" -v ns="$elapsed" 'BEGIN { printf "%.1f", b * 1000 / ns }')
started=$(date +%s%N)
timeout 45 dd if="$PROBE/disk.bin" of=/dev/null bs=8M iflag=direct status=none
elapsed=$(( $(date +%s%N) - started ))
read=$(awk -v b="$BYTES" -v ns="$elapsed" 'BEGIN { printf "%.1f", b * 1000 / ns }')
echo "[preflight] disk write=$write MB/s read=$read MB/s" >&2
awk -v w="$write" -v r="$read" -v mw="$MIN_WRITE" -v mr="$MIN_READ" \
  'BEGIN { exit !(w >= mw && r >= mr) }' \
  || { echo "[preflight] FAIL: disk below required $MIN_WRITE/$MIN_READ MB/s; model download blocked" >&2; exit 1; }

REPO="${MODEL_REPO:-huihui-ai/Huihui-GLM-5.3-abliterated-GGUF}"
: "${MODEL_REVISION:?MODEL_REVISION must be set}"
URL="https://huggingface.co/$REPO/resolve/$MODEL_REVISION/UD-IQ1_S/GLM-5.3-UD-IQ1_S-00005-of-00006.gguf"
echo "[preflight] testing 128 MiB Hugging Face download" >&2
stats=$(curl -fsSL --connect-timeout 20 --max-time 60 --speed-limit 1048576 --speed-time 20 \
  --range 0-134217727 --max-filesize 134217728 -o "$PROBE/network.bin" \
  -w '%{http_code} %{size_download} %{speed_download}' "$URL")
read -r code downloaded speed <<< "$stats"
[ "$code" = 206 ] && [ "$(stat -c %s "$PROBE/network.bin")" = 134217728 ] \
  || { echo "[preflight] FAIL: unexpected range response ($stats); model download blocked" >&2; exit 1; }
echo "[preflight] Hugging Face $(awk -v s="$speed" 'BEGIN { printf "%.1f", s / 1000000 }') MB/s" >&2
awk -v speed="$speed" -v minimum="$MIN_HF" 'BEGIN { exit !(speed / 1000000 >= minimum) }' \
  || { echo "[preflight] FAIL: Hugging Face below $MIN_HF MB/s; model download blocked" >&2; exit 1; }
echo "[preflight] PASS: starting model download" >&2
