"""Queue adapter for a local llama-server; weights stay outside the image."""
import atexit
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

MODEL_REPO = "Abiray/DeepSeek-V4.1-Flash-1017-Uncensored-GSQ-RCO-IQ2_XXS-GGUF"
PREFIX = "DeepSeek-V4.1-Flash-1017-GSQ-RCO-IQ2_XXS"
ENGRAM = "DeepSeek-V4.1-Flash-Engram-IQ4_NL.gguf"
EXPECTED = {
    f"{PREFIX}-00001-of-00006.gguf": 5780704,
    f"{PREFIX}-00002-of-00006.gguf": 39661282624,
    f"{PREFIX}-00003-of-00006.gguf": 39851072320,
    f"{PREFIX}-00004-of-00006.gguf": 39111455584,
    f"{PREFIX}-00005-of-00006.gguf": 19951637632,
    ENGRAM: 110595290816,
}
SERVER = None


def prepare_model():
    # MODEL_DIR can reference a read-only Runpod Model Store snapshot or local mount.
    source = os.environ.get("MODEL_DIR")
    if source:
        source = Path(source)
    else:
        if os.environ.get("ALLOW_DOWNLOAD") != "1":
            raise RuntimeError("Set MODEL_DIR to preloaded weights, or ALLOW_DOWNLOAD=1 with a persistent volume")
        volume = Path("/runpod-volume")
        if not os.path.ismount(volume):
            raise RuntimeError("Downloads require a mounted persistent /runpod-volume")
        from huggingface_hub import snapshot_download
        from runpod.serverless import VolumeCache
        from filelock import FileLock
        revision = os.environ["MODEL_REVISION"]
        source = Path("/opt/model-cache")
        # Regular local files permit complete VolumeCache hydration, without
        # relying on HF snapshot symlinks being copied by the mirror.
        namespace = "deepseek-v41-" + revision[:16]
        cache = VolumeCache(dirs=[str(source)], namespace=namespace,
                            best_effort=False, max_workers=2)
        if not cache.available:
            raise RuntimeError("Persistent model cache is unavailable")
        root = volume / ".cache" / namespace
        root.mkdir(parents=True, exist_ok=True)
        # A killed worker can leave incomplete copies. Serialize preparation
        # before deleting only this model cache's abandoned copy files.
        with FileLock(str(root / ".prepare.lock"), timeout=1800):
            for partial in root.rglob("*.rpvc.tmp"):
                print(f"Removing interrupted cache copy: {partial.name}", flush=True)
                partial.unlink()
            print("Restoring persistent model cache", flush=True)
            restored = cache.hydrate()
            print(f"Cache restore completed: {restored} files", flush=True)
            missing = []
            for filename, size in EXPECTED.items():
                candidate = source / filename
                valid = candidate.is_file() and candidate.stat().st_size == size
                if valid:
                    with candidate.open("rb") as fh:
                        valid = fh.read(4) == b"GGUF"
                if not valid:
                    if candidate.exists():
                        candidate.unlink()
                    missing.append(filename)
            if missing:
                print(f"Downloading {len(missing)} missing model files", flush=True)
                snapshot_download(
                    MODEL_REPO, revision=revision, local_dir=str(source),
                    allow_patterns=missing, max_workers=2,
                )
            else:
                print("All model weights restored; no Hugging Face download needed", flush=True)
            print("Saving model cache synchronously before serving jobs", flush=True)
            cache.sync(background=False)
            mirror = root / "big" / "opt" / "model-cache"
            for filename, size in EXPECTED.items():
                saved = mirror / filename
                if not saved.is_file() or saved.stat().st_size != size:
                    raise RuntimeError(f"Persistent cache verification failed: {filename}")
            print("Persistent cache verified: all 6 GGUF files", flush=True)
    # Materialize links in writable local storage, never mutate a provider cache.
    links = Path(tempfile.mkdtemp(prefix="deepseek-"))
    for filename, size in EXPECTED.items():
        path = source / filename
        if not path.is_file() or path.stat().st_size != size:
            raise RuntimeError(f"Missing or unexpected file size: {filename}")
        with path.open("rb") as f:
            if f.read(4) != b"GGUF":
                raise RuntimeError(f"Invalid GGUF header: {filename}")
        (links / filename).symlink_to(path.resolve())
    (links / f"{PREFIX}-00006-of-00006.gguf").symlink_to(ENGRAM)
    return links / f"{PREFIX}-00001-of-00006.gguf"


def stop_server():
    if SERVER is not None and SERVER.poll() is None:
        SERVER.terminate()
        try:
            SERVER.wait(timeout=10)
        except subprocess.TimeoutExpired:
            SERVER.kill()
            SERVER.wait()


def start_server():
    global SERVER
    model = prepare_model()
    argv = ["/app/llama-server", "--model", str(model), "--host", "127.0.0.1",
            "--port", "8080", "--jinja", "--ctx-size", "4096", "--parallel", "1",
            "--n-gpu-layers", "999", "--alias", "deepseek-local"]
    argv += shlex.split(os.environ.get("LLAMA_EXTRA_ARGS", ""))
    SERVER = subprocess.Popen(argv)
    atexit.register(stop_server)
    deadline = time.monotonic() + int(os.environ.get("STARTUP_TIMEOUT", "1200"))
    while time.monotonic() < deadline:
        if SERVER.poll() is not None:
            raise RuntimeError(f"llama-server exited with code {SERVER.returncode}; inspect worker logs")
        try:
            with urllib.request.urlopen("http://127.0.0.1:8080/health", timeout=2) as response:
                if response.status == 200:
                    return
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(1)
    stop_server()
    raise RuntimeError("llama-server startup timeout")


def handler(job):
    data = job.get("input")
    if not isinstance(data, dict):
        raise ValueError("input must be an object")
    messages = data.get("messages")
    if not isinstance(messages, list) or not messages or any(
        not isinstance(m, dict) or m.get("role") not in {"system", "user", "assistant"}
        or not isinstance(m.get("content"), str) for m in messages
    ):
        raise ValueError("messages must contain role/content text objects")
    maximum = data.get("max_tokens", 128)
    if type(maximum) is not int or not 1 <= maximum <= 2048:
        raise ValueError("max_tokens must be an integer from 1 to 2048")
    if SERVER is None or SERVER.poll() is not None:
        raise RuntimeError("llama-server is unavailable")
    payload = {"model": "deepseek-local", "messages": messages,
               "max_tokens": maximum, "stream": False}
    request = urllib.request.Request(
        "http://127.0.0.1:8080/v1/chat/completions",
        data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=540) as response:
        return json.load(response)


if __name__ == "__main__":
    import runpod
    start_server()
    runpod.serverless.start({"handler": handler})
