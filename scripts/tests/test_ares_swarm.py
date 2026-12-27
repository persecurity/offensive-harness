"""Tests for the optional local Ares AD swarm integration."""
from __future__ import annotations

import fcntl
import importlib.util
import os
from pathlib import Path
import socket
import stat
import subprocess
import tempfile
import threading
import time
import unittest


REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "ares-swarm.sh"
ARES_YAML = REPO / "ares" / "ares.local.yaml"
ARES_ENV_EXAMPLE = REPO / "ares" / ".env.example"
ARES_COMPOSE = REPO / "ares" / "docker-compose.yml"
ARES_SKILL = REPO / "skills" / "ares-ad-swarm" / "SKILL.md"
MAINTAIN = REPO / "t3-code" / "harness-maintenance" / "maintain.py"
RED_ROLES = (
    "recon",
    "credential_access",
    "cracker",
    "acl",
    "privesc",
    "lateral",
    "coercion",
)
REQUIRED_ENV_KEYS = (
    "ARES_REDIS_URL",
    "OPENAI_API_KEY",
    "ARES_MAX_CONCURRENT_TASKS",
    "ARES_MAX_TASKS_PER_ROLE",
)

MOCK_ARES = r"""#!/usr/bin/env bash
set -euo pipefail
args=("$@")
filtered=()
i=0
while [[ $i -lt ${#args[@]} ]]; do
  case "${args[$i]}" in
    --redis-url|--env-file)
      i=$((i + 2))
      ;;
    *)
      filtered+=("${args[$i]}")
      i=$((i + 1))
      ;;
  esac
done
if [[ -n "${ARES_MOCK_LOG:-}" ]]; then
  printf '%s\n' "${filtered[*]}" >>"$ARES_MOCK_LOG"
fi
cmd="${filtered[0]:-}"
case "$cmd" in
  config)
    echo "Config OK: mock (${filtered[*]})"
    exit 0
    ;;
  orchestrator|worker)
    trap 'exit 0' TERM INT
    while :; do sleep 0.2; done
    ;;
  ops)
    printf 'ops %s\n' "${filtered[*]:1}"
    exit 0
    ;;
  *)
    echo "unexpected mock argv: ${filtered[*]}" >&2
    exit 1
    ;;
esac
"""


def run_script(args, env=None, cwd=None, timeout=20):
    merged = os.environ.copy()
    if env:
        merged.update(env)
    return subprocess.run(
        ["bash", str(SCRIPT), *args],
        cwd=cwd or REPO,
        env=merged,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


class PingRedis:
    def __init__(self):
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.port = self.sock.getsockname()[1]
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def _loop(self):
        self.sock.settimeout(0.2)
        while not self.stop.is_set():
            try:
                conn, _ignored = self.sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            with conn:
                try:
                    conn.recv(256)
                    conn.sendall(b"+PONG\r\n")
                except OSError:
                    pass

    def close(self):
        self.stop.set()
        try:
            self.sock.close()
        except OSError:
            pass


def load_maintain():
    spec = importlib.util.spec_from_file_location("maintain_ares_test", MAINTAIN)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class AresConfigTests(unittest.TestCase):
    def setUp(self):
        self.yaml = ARES_YAML.read_text()

    def test_files_exist(self):
        self.assertTrue(ARES_YAML.is_file())
        self.assertTrue(ARES_ENV_EXAMPLE.is_file())
        self.assertTrue(ARES_COMPOSE.is_file())
        self.assertTrue(SCRIPT.is_file())
        self.assertTrue(ARES_SKILL.is_file())

    def test_grafana_disabled_and_no_cloud_endpoints(self):
        grafana = self.yaml.split("grafana:", 1)[1].split("observability:", 1)[0]
        self.assertRegex(grafana, r"(?m)^\s+enabled:\s+false\s*$")
        combined = self.yaml.lower()
        for needle in (
            "amazonaws",
            "svc.cluster.local",
            "eks.amazonaws",
            "grafana.enabled: true",
        ):
            self.assertNotIn(needle, combined)
        self.assertNotIn("0.0.0.0", self.yaml)
        observability = self.yaml.split("observability:", 1)[1]
        self.assertIn('loki_url: ""', observability)
        self.assertIn('prometheus_url: ""', observability)

    def test_stop_on_domain_admin_and_roles(self):
        self.assertRegex(self.yaml, r"(?m)^\s+stop_on_domain_admin:\s+true\s*$")
        self.assertRegex(self.yaml, r"(?m)^\s+stop_on_golden_ticket:\s+false\s*$")
        agents = self.yaml.split("agents:", 1)[1].split("timeouts:", 1)[0]
        self.assertIn("orchestrator:", agents)
        for role in RED_ROLES:
            self.assertIn(f"{role}:", agents)

    def test_env_example_keys_and_placeholders(self):
        text = ARES_ENV_EXAMPLE.read_text()
        self.assertNotRegex(text, r"(?m)^(OPENAI_BASE_URL|ARES_MODEL_FOR_\w+|ARES_BIN)=")
        for key in REQUIRED_ENV_KEYS:
            self.assertRegex(text, rf"(?m)^{key}=")
        self.assertIn("ARES_REDIS_URL=redis://127.0.0.1:6379/0", text)
        self.assertIn("ARES_MAX_CONCURRENT_TASKS=4", text)
        self.assertIn("ARES_MAX_TASKS_PER_ROLE=2", text)
        self.assertIn("REPLACE_ME", text)
        self.assertNotRegex(text, r"\bsk-or-v1-[A-Za-z0-9_-]{20,}\b")
        self.assertNotRegex(text, r"\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b")

    def test_compose_binds_loopback_only(self):
        text = ARES_COMPOSE.read_text()
        self.assertIn("127.0.0.1:6379:6379", text)
        self.assertIn("redis:7-alpine", text)
        self.assertIn("healthcheck:", text)
        self.assertRegex(text, r'(?m)^\s+-\s+"127\.0\.0\.1:6379:6379"\s*$')
        self.assertNotRegex(text, r'(?m)^\s+-\s+"0\.0\.0\.0:6379:6379"\s*$')
        self.assertIn("tun0", text)
        self.assertIn("network_mode: host", text)


class AresSkillAndMaintainTests(unittest.TestCase):
    def test_skill_describes_three_way_split(self):
        text = ARES_SKILL.read_text()
        self.assertIn("HexStrike AI", text)
        self.assertIn("Strix", text)
        self.assertIn("Ares", text)
        self.assertIn("scripts/ares-swarm.sh doctor", text)
        self.assertIn("inject-credential", text)
        self.assertIn("openai/", text)
        self.assertIn("OPENAI_BASE_URL", text)

    def test_maintain_py_still_only_syncs_pentest_ops_brain(self):
        maintain = load_maintain()
        self.assertEqual(maintain.shared_skill_dir().name, "pentest-ops-brain")
        source = MAINTAIN.read_text()
        self.assertNotIn("ares-ad-swarm", source)
        self.assertIn("pentest-ops-brain", source)

    def test_offensive_skill_count_unchanged(self):
        skills = REPO / "shared" / "skills"
        offensive = sorted(skills.glob("offensive-*"))
        self.assertEqual(len(offensive), 81)
        self.assertFalse((skills / "ares-ad-swarm").exists())


class AresSwarmScriptTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.runtime = self.root / "runtime"
        self.mock = self.root / "ares"
        self.mock.write_text(MOCK_ARES)
        self.mock.chmod(self.mock.stat().st_mode | stat.S_IEXEC)
        self.log = self.root / "mock.log"
        self.env_file = self.root / ".env"
        self.env_file.write_text(
            "OPENAI_API_KEY=sk-REPLACE_ME\n"
            "ARES_LLM_MODEL=openai/gpt-4.1\n"
        )
        self.base_env = {
            "ARES_DIR": str(self.root),
            "ARES_CONFIG": str(ARES_YAML),
            "ARES_ENV_FILE": str(self.env_file),
            "ARES_ENV_EXAMPLE": str(ARES_ENV_EXAMPLE),
            "ARES_COMPOSE_FILE": str(ARES_COMPOSE),
            "ARES_RUNTIME_DIR": str(self.runtime),
            "ARES_BIN": str(self.mock),
            "ARES_SKIP_DOCKER": "1",
            "ARES_MOCK_LOG": str(self.log),
        }

    def tearDown(self):
        run_script(["stop"], env=self.base_env)
        self.temp.cleanup()

    def env_with_redis(self, server):
        env = dict(self.base_env)
        env["ARES_REDIS_URL"] = f"redis://127.0.0.1:{server.port}/0"
        return env

    def test_unsafe_env(self):
        for line in ("PATH=/tmp", "BASH_ENV=file", "ARES_BIN=other", "OPENAI_API_KEY",
                     'OPENAI_API_KEY="unfinished', "OPENAI_BASE_URL=ignored"):
            with self.subTest(line=line):
                self.env_file.write_text(line)
                result = run_script(["start", "--dry-run"], env=self.base_env)
                self.assertEqual(result.returncode, 2)

    def test_literal_env(self):
        marker = self.root / "unexpected"
        self.env_file.write_text(f'OPENAI_API_KEY="$(touch {marker}) # a=b"')
        result = run_script(["start", "--dry-run"], env=self.base_env)
        self.assertEqual(result.returncode, 0)
        self.assertFalse(marker.exists())

    def test_redis_secrets(self):
        env = dict(self.base_env, ARES_REDIS_URL="redis://user:dummy-secret@127.0.0.1:6379/0")
        for args in (["doctor"], ["start", "--dry-run"], ["status"]):
            result = run_script(args, env=env)
            self.assertEqual(result.returncode, 2)
            self.assertNotIn("dummy-secret", result.stdout + result.stderr)
        self.assertFalse(self.log.exists())

    def test_stop_refuses_unrelated_process(self):
        child = subprocess.Popen(["sleep", "30"])
        try:
            folder = self.runtime / "pids"
            self.runtime.mkdir(mode=0o700)
            folder.mkdir(mode=0o700)
            record = folder / "orchestrator.pid"
            for value in ("0", "1", "invalid", str(child.pid), f"{child.pid} " + "a"*32):
                record.write_text(value + "\n")
                result = run_script(["stop"], env=self.base_env)
                self.assertNotEqual(result.returncode, 0)
                self.assertTrue(record.exists())
                self.assertIsNone(child.poll())
        finally:
            child.terminate()
            child.wait()

    def test_busy_runtime(self):
        self.runtime.mkdir(mode=0o700)
        folder = self.runtime / "pids"
        folder.mkdir(mode=0o700)
        fd = os.open(folder, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            result = run_script(["stop"], env=self.base_env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Runtime is busy", result.stderr)
        finally:
            os.close(fd)

    def test_partial_failure_cleanup(self):
        server = PingRedis()
        self.addCleanup(server.close)
        self.mock.write_text(MOCK_ARES.replace("orchestrator|worker)", "worker) exit 1 ;;\n  orchestrator)"))
        result = run_script(["start", "--roles", "recon"], env=self.env_with_redis(server))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("started orchestrator", result.stdout)
        self.assertEqual(list((self.runtime / "pids").iterdir()), [])

    def test_unreachable_redis(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            env = dict(self.base_env, ARES_REDIS_URL=f"redis://127.0.0.1:{sock.getsockname()[1]}/0")
            result = run_script(["start"], env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Redis not reachable", result.stderr)
        self.assertFalse(list(self.runtime.rglob("*.pid")))

    def test_missing_binary(self):
        env = dict(self.base_env, ARES_BIN=str(self.root / "absent"))
        result = run_script(["start", "--dry-run"], env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("binary not found", result.stderr)

    def test_help(self):
        result = run_script(["--help"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("doctor", result.stdout)
        self.assertIn("start", result.stdout)
        self.assertIn("inject-credential", result.stdout)

    def test_start_dry_run_all_and_subset(self):
        all_roles = run_script(["start", "--dry-run"], env=self.base_env)
        self.assertEqual(all_roles.returncode, 0, all_roles.stderr + all_roles.stdout)
        self.assertIn("DRY-RUN", all_roles.stdout)
        self.assertIn("orchestrator", all_roles.stdout)
        for role in RED_ROLES:
            self.assertIn(f"ARES_WORKER_ROLE={role}", all_roles.stdout)
        subset = run_script(
            ["start", "--roles", "recon,cracker", "--dry-run"], env=self.base_env
        )
        self.assertEqual(subset.returncode, 0, subset.stderr)
        self.assertIn("ARES_WORKER_ROLE=recon", subset.stdout)
        self.assertIn("ARES_WORKER_ROLE=cracker", subset.stdout)
        self.assertNotIn("ARES_WORKER_ROLE=lateral", subset.stdout)
        self.assertFalse(self.log.exists())

    def test_invalid_role_rejected(self):
        result = run_script(
            ["start", "--roles", "recon,wizard", "--dry-run"], env=self.base_env
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("invalid worker role: wizard", result.stderr)

    def test_doctor_with_mock_ares_and_redis(self):
        server = PingRedis()
        self.addCleanup(server.close)
        result = run_script(["doctor"], env=self.env_with_redis(server))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("OK   ares binary", result.stdout)
        self.assertIn("OK   ares config validate", result.stdout)
        self.assertIn("OK   Redis PONG", result.stdout)
        self.assertIn("WARN OPENAI_API_KEY is missing or still a placeholder", result.stdout)

    def test_start_status_stop_lifecycle(self):
        server = PingRedis()
        self.addCleanup(server.close)
        env = self.env_with_redis(server)
        start = run_script(["start", "--roles", "recon,cracker"], env=env)
        self.assertEqual(start.returncode, 0, start.stdout + start.stderr)
        orch = self.runtime / "pids" / "orchestrator.pid"
        recon = self.runtime / "pids" / "worker-recon.pid"
        cracker = self.runtime / "pids" / "worker-cracker.pid"
        lateral = self.runtime / "pids" / "worker-lateral.pid"
        self.assertTrue(orch.is_file())
        self.assertTrue(recon.is_file())
        self.assertTrue(cracker.is_file())
        self.assertFalse(lateral.exists())
        orch_pid = int(orch.read_text().split()[0])
        recon_pid = int(recon.read_text().split()[0])
        self.assertTrue(Path(f"/proc/{orch_pid}").exists())
        self.assertTrue(Path(f"/proc/{recon_pid}").exists())
        status = run_script(["status"], env=env)
        self.assertEqual(status.returncode, 0, status.stdout + status.stderr)
        self.assertIn("Redis: up", status.stdout)
        self.assertIn("orchestrator: running pid=", status.stdout)
        self.assertIn("worker-recon: running pid=", status.stdout)
        self.assertIn("worker-cracker: running pid=", status.stdout)
        self.assertIn("worker-lateral: stopped", status.stdout)
        stop = run_script(["stop"], env=env)
        self.assertEqual(stop.returncode, 0, stop.stdout + stop.stderr)
        time.sleep(0.3)
        self.assertFalse(Path(f"/proc/{orch_pid}").exists())
        self.assertFalse(Path(f"/proc/{recon_pid}").exists())
        self.assertFalse(orch.exists())
        self.assertFalse(recon.exists())
        after = run_script(["status"], env=env)
        self.assertIn("orchestrator: stopped", after.stdout)
        self.assertIn("worker-recon: stopped", after.stdout)

    def test_passthrough_loads_env(self):
        server = PingRedis()
        self.addCleanup(server.close)
        env = self.env_with_redis(server)
        result = run_script(
            ["submit", "lab.htb", "lab.htb", "--ips", "10.129.0.10"], env=env
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        logged = self.log.read_text()
        self.assertIn("ops submit lab.htb lab.htb --ips 10.129.0.10", logged)


if __name__ == "__main__":
    unittest.main()
