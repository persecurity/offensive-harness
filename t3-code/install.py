#!/usr/bin/env python3
"""Register the existing Vast endpoint as a dedicated Pi instance in T3 Code."""
import datetime
import json
from pathlib import Path
import shutil

root = Path(__file__).resolve().parent
config = Path.home() / ".t3/userdata/settings.json"
data = json.loads(config.read_text())
backup = config.with_name("settings.json.vast-backup-" + datetime.datetime.now().strftime("%Y%m%dT%H%M%S%f"))
shutil.copy2(config, backup)
backup.chmod(0o600)
data.setdefault("providerInstances", {})["vast"] = {
    "driver": "pi",
    "displayName": "DeepSeek — Vast.ai",
    "enabled": True,
    "config": {
        "enabled": True,
        "binaryPath": str(root / "pi-vast"),
        "launchArgs": "--provider vast --model deepseek-local",
        "customModels": [
            {"slug": "vast/deepseek-local", "name": "DeepSeek V4.1 Flash — Vast.ai"}
        ],
    },
}
temporary = config.with_name("settings.json.vast-tmp")
temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
temporary.chmod(0o600)
temporary.replace(config)
print(f"Added DeepSeek — Vast.ai to T3 Code. Backup: {backup}")
