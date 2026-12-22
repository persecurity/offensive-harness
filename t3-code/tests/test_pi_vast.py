"""Launcher tests for pi-vast readiness discovery and protocol safety."""
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

T3 = Path(__file__).resolve().parents[1]
REPO = T3.parent
PI_VAST = T3 / "pi-vast"
MODELS_JSON = T3 / "models.json"
BUNDLED_SCRIPTS = (
    REPO / "harnesses" / "grok" / "ensure-harness.sh",
    T3 / "harness-maintenance" / "runtime" / "ensure-harness.sh",
)


class PiVastLauncherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "t3-code"
        self.root.mkdir()
        shutil.copy2(PI_VAST, self.root / "pi-vast")
        (self.root / "pi-vast").chmod(0o755)
        shutil.copy2(MODELS_JSON, self.root / "models.json")
        cli = (
            self.root
            / "runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
        )
        cli.parent.mkdir(parents=True)
        cli.write_text("console.log('pi-cli')\n")
        self.node = self.root / "node"
        self.node.write_text(
            "#!/bin/sh\n"
            "printf 'GRAPHITI=%s\\n' \"${HARNESS_GRAPHITI_UNAVAILABLE-unset}\"\n"
            "printf 'PI_OK\\n'\n"
        )
        self.node.chmod(self.node.stat().st_mode | stat.S_IEXEC)
        self.hexstrike = Path(self.temp.name) / "hexstrike-ai"
        self.hexstrike.mkdir()
        self.marker = Path(self.temp.name) / "preflight-ran"

    def write_script(self, path, code, label):
        path.write_text(
            "#!/bin/sh\n"
            f"printf '%s\\n' '{label}'\n"
            f"printf '%s\\n' '{label}' > '{self.marker}'\n"
            f"exit {code}\n"
        )
        path.chmod(0o755)
        return path

    def launch(self, args=None, extra_env=None, cwd=None):
        env = os.environ.copy()
        for key in (
            "HARNESS_ENSURE",
            "HARNESS_ENSURE_SCRIPT",
            "HEXSTRIKE_ROOT",
            "HARNESS_GRAPHITI_UNAVAILABLE",
        ):
            env.pop(key, None)
        env.update(
            {
                "LLAMA_API_KEY": "test-key",
                "NODE_BIN": str(self.node),
                "VAST_ENV_FILE": str(self.root / "missing.env"),
            }
        )
        if extra_env:
            env.update(extra_env)
        return subprocess.run(
            [sys.executable, str(self.root / "pi-vast"), *(args or ["--mode", "rpc"])],
            capture_output=True,
            text=True,
            env=env, cwd=cwd,
        )

    def test_checked_file_takes_precedence_over_path(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 0, "local")
        self.write_script(self.root / "ensure-harness.sh", 1, "wrong-file")
        for options in ({"HEXSTRIKE_ROOT": "."}, {"HARNESS_ENSURE_SCRIPT": "./ensure-harness.sh"}):
            with self.subTest(options=options):
                result = self.launch(extra_env=options, cwd=self.hexstrike)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.marker.read_text().strip(), "local")

    def test_default_discovery_uses_hexstrike_root_script(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 0, "default-ready")
        result = self.launch(extra_env={"HEXSTRIKE_ROOT": str(self.hexstrike)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "GRAPHITI=unset\nPI_OK\n")
        self.assertIn("default-ready", result.stderr)
        self.assertNotIn("default-ready", result.stdout)
        self.assertEqual(self.marker.read_text(), "default-ready\n")

    def test_bundled_repo_scripts_are_not_used_as_the_default(self):
        for path in BUNDLED_SCRIPTS:
            self.assertTrue(path.is_file(), path)
        result = self.launch()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "GRAPHITI=unset\nPI_OK\n")
        self.assertFalse(self.marker.exists())
        self.assertEqual(result.stderr, "")

    def test_override_beats_hexstrike_root_default(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 1, "default-should-not-run")
        override = self.write_script(
            Path(self.temp.name) / "custom-ensure.sh", 0, "override-ready"
        )
        result = self.launch(
            extra_env={
                "HEXSTRIKE_ROOT": str(self.hexstrike),
                "HARNESS_ENSURE_SCRIPT": str(override),
            }
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "GRAPHITI=unset\nPI_OK\n")
        self.assertIn("override-ready", result.stderr)
        self.assertNotIn("default-should-not-run", result.stderr)
        self.assertEqual(self.marker.read_text(), "override-ready\n")

    def test_disable_flag_skips_default_and_override(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 1, "default-should-not-run")
        override = self.write_script(
            Path(self.temp.name) / "custom-ensure.sh", 1, "override-should-not-run"
        )
        result = self.launch(
            extra_env={
                "HARNESS_ENSURE": "0",
                "HEXSTRIKE_ROOT": str(self.hexstrike),
                "HARNESS_ENSURE_SCRIPT": str(override),
            }
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "GRAPHITI=unset\nPI_OK\n")
        self.assertFalse(self.marker.exists())
        self.assertEqual(result.stderr, "")

    def test_missing_hexstrike_script_skips_preflight(self):
        result = self.launch(extra_env={"HEXSTRIKE_ROOT": str(self.hexstrike)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "GRAPHITI=unset\nPI_OK\n")
        self.assertFalse(self.marker.exists())

    def test_degraded_mode_sets_graphiti_unavailable_and_continues(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 10, "degraded")
        result = self.launch(extra_env={"HEXSTRIKE_ROOT": str(self.hexstrike)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "GRAPHITI=1\nPI_OK\n")
        self.assertIn("degraded", result.stderr)
        self.assertNotIn("degraded", result.stdout)

    def test_ready_preflight_clears_graphiti_unavailable(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 0, "ready")
        result = self.launch(
            extra_env={
                "HEXSTRIKE_ROOT": str(self.hexstrike),
                "HARNESS_GRAPHITI_UNAVAILABLE": "1",
            }
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "GRAPHITI=unset\nPI_OK\n")
        self.assertIn("ready", result.stderr)

    def test_failure_propagates_and_does_not_start_pi(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 1, "hexstrike-down")
        result = self.launch(extra_env={"HEXSTRIKE_ROOT": str(self.hexstrike)})
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("hexstrike-down", result.stderr)
        self.assertNotIn("PI_OK", result.stdout)

    def test_utility_commands_skip_preflight(self):
        self.write_script(self.hexstrike / "ensure-harness.sh", 1, "should-not-run")
        env = {"HEXSTRIKE_ROOT": str(self.hexstrike)}
        for args in (
            ["--version"],
            ["--list-models", "vast"],
            ["mcp", "list"],
            ["auth"],
            ["--help"],
        ):
            with self.subTest(args=args):
                if self.marker.exists():
                    self.marker.unlink()
                result = self.launch(args=args, extra_env=env)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, "GRAPHITI=unset\nPI_OK\n")
                self.assertFalse(self.marker.exists())
                self.assertNotIn("should-not-run", result.stderr)


if __name__ == "__main__":
    unittest.main()
