#!/usr/bin/env python3
"""Keep the GLM Vast SSH tunnel (glm/glmctl.py, port 18090) running under systemd --user.

Separate unit from deepseek-vast-tunnel.service; installing it does not touch that one.
Run it after `glm/glmctl.py up`; the unit only tunnels to the instance in glm/.instance.
"""
from pathlib import Path
import os
import shutil
import subprocess

root = Path(__file__).resolve().parent.parent
units = Path.home() / ".config/systemd/user"
units.mkdir(parents=True, exist_ok=True)
target = units / "glm-vast-tunnel.service"
if target.exists():
    shutil.copy2(target, target.with_suffix(".service.bak"))
path = os.pathsep.join([str(Path.home() / ".local/bin"), "/usr/local/bin", "/usr/bin", "/bin"])
target.write_text(f'''[Unit]
Description=GLM-5.3 abliterated Vast.ai SSH tunnel and local API relay
StartLimitIntervalSec=0

[Service]
Type=simple
Environment="PATH={path}"
Environment="VAST_SSH_TRANSPORT=proxy"
ExecStart=/usr/bin/python3 -u "{root / 'models/glm/glmctl.py'}" tunnel
Restart=always
RestartSec=10
TimeoutStopSec=15
KillMode=control-group

[Install]
WantedBy=default.target
''')
subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
subprocess.run(["systemctl", "--user", "enable", "--now", target.name], check=True)
print(f"Enabled {target.name}")
