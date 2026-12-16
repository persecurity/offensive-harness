# GLM 5.3 (Huihui abliterated GGUF) on Vast.ai

Controller for `huihui-ai/Huihui-GLM-5.3-abliterated-GGUF` (quant `UD-IQ1_S`, ~217 GB,
6 shards) served by llama.cpp on a rented Vast.ai GPU box, reached via SSH tunnel at
`http://127.0.0.1:18090/v1` (model `glm-abliterated`, key `LLAMA_API_KEY` from `../.env`).

Full English guide (rent, preflight, tunnels, T3 wiring, cost hygiene, safety):
[`docs/vast-ai-local-models/README.md`](../../docs/vast-ai-local-models/README.md).

Quick reference (run from the repo root):

```bash
python3 models/glm/glmctl.py --help
python3 models/glm/glmctl.py search --fast --max-price 10
python3 models/glm/glmctl.py up --fast --max-price 10
python3 models/glm/glmctl.py status      # until 6/6 files + health 200
python3 models/glm/glmctl.py tunnel
python3 models/glm/glmctl.py test
python3 models/glm/glmctl.py destroy
python3 -m unittest discover -s models/glm -p 'test_*.py' -v
```

Files: `glmctl.py` (controller), `start.sh` (runs in the instance: resumable download with
stall watchdog, sha256 check, llama-server), `preflight.sh` (disk / network gate before the
download), `test_*.py` (offline tests). Runtime files (`.instance`, `known_hosts`) are git-ignored.

