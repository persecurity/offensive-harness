#!/bin/bash
# Runs inside the Vast.ai container (image ghcr.io/persecurity/deepseek-runpod:0.1.4).
# Downloads the pinned GGUF revision to local disk, verifies sizes/headers,
# then serves llama-server on loopback:8080 protected by LLAMA_API_KEY.
set -euo pipefail
: "${LLAMA_API_KEY:?LLAMA_API_KEY must be set}"
: "${MODEL_REVISION:?MODEL_REVISION must be set}"
export MODEL_ROOT="${MODEL_ROOT:-/workspace/model}"
mkdir -p "$MODEL_ROOT"

/opt/worker/bin/python - <<'PY'
import os, sys
from pathlib import Path
sys.path.insert(0, "/opt/deepseek")
from worker import MODEL_REPO, PREFIX, ENGRAM, EXPECTED   # same pinned file list as Runpod
from huggingface_hub import snapshot_download

root = Path(os.environ["MODEL_ROOT"])
def valid(name, size):
    p = root / name
    if not p.is_file() or p.stat().st_size != size:
        return False
    with p.open("rb") as f:
        return f.read(4) == b"GGUF"

missing = [n for n, s in EXPECTED.items() if not valid(n, s)]
if missing:
    print(f"[start] downloading {len(missing)} files", flush=True)
    snapshot_download(MODEL_REPO, revision=os.environ["MODEL_REVISION"],
                      local_dir=str(root), allow_patterns=missing, max_workers=8)
bad = [n for n, s in EXPECTED.items() if not valid(n, s)]
if bad:
    sys.exit(f"[start] verification failed: {bad}")
link = root / f"{PREFIX}-00006-of-00006.gguf"
if not link.is_symlink():
    link.symlink_to(ENGRAM)
print("[start] all 6 GGUF files verified", flush=True)
PY

echo "[start] launching llama-server" >&2
exec /app/llama-server \
  --model "$MODEL_ROOT/DeepSeek-V4.1-Flash-1017-GSQ-RCO-IQ2_XXS-00001-of-00006.gguf" \
  --host "${LLAMA_HOST:-127.0.0.1}" --port 8080 --api-key "$LLAMA_API_KEY" \
  --jinja --ctx-size "${CTX_SIZE:-1048576}" --parallel 1 --n-gpu-layers 999 \
  --n-predict 65536 \
  --alias deepseek-local ${LLAMA_EXTRA_ARGS:-}
