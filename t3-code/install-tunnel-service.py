#!/usr/bin/env python3
"""Keep the existing Vast SSH tunnel running with the user's systemd manager."""
from pathlib import Path
import os
import shutil
import subprocess

root = Path(__file__).resolve().parent.parent
units = Path.home() / ".config/systemd/user"
units.mkdir(parents=True, exist_ok=True)
target = units / "deepseek-vast-tunnel.service"
if target.exists():
    shutil.copy2(target, target.with_suffix(".service.bak"))
path = os.pathsep.join([str(Path.home() / ".local/bin"), "/usr/local/bin", "/usr/bin", "/bin"])
target.write_text(f'''[Unit]
Description=DeepSeek Vast.ai SSH tunnel and local API relay
StartLimitIntervalSec=0

[Service]
Type=simple
Environment="PATH={path}"
Environment="VAST_SSH_TRANSPORT=proxy"
ExecStart=/usr/bin/python3 -u "{root / 'models/vast/vastctl.py'}" tunnel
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
