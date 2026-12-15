#!/usr/bin/env python3
"""Register the Huihui GLM-5.3 abliterated endpoint (glm/glmctl.py) as a Pi instance in T3 Code.

Adds only the "vast-glm" instance; the DeepSeek "vast" instance and all other
settings are kept. A backup of settings.json is written next to it.
"""
import datetime
import json
from pathlib import Path
import shutil

root = Path(__file__).resolve().parent
config = Path.home() / ".t3/userdata/settings.json"
data = json.loads(config.read_text())
backup = config.with_name("settings.json.glm-backup-" + datetime.datetime.now().strftime("%Y%m%dT%H%M%S%f"))
shutil.copy2(config, backup)
backup.chmod(0o600)
data.setdefault("providerInstances", {})["vast-glm"] = {
    "driver": "pi",
    "displayName": "GLM-5.3 — Vast.ai",
    "enabled": True,
    "config": {
        "enabled": True,
        "binaryPath": str(root / "pi-vast"),
        "launchArgs": "--provider vast-glm --model glm-abliterated",
        "customModels": [
            {"slug": "vast-glm/glm-abliterated", "name": "GLM-5.3 — Vast.ai"}
        ],
    },
}
temporary = config.with_name("settings.json.glm-tmp")
temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
temporary.chmod(0o600)
temporary.replace(config)
print(f"Added GLM-5.3 — Vast.ai to T3 Code. Backup: {backup}")
