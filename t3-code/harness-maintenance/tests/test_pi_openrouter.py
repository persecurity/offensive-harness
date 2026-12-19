"""Launcher tests for pi-openrouter readiness discovery and protocol safety."""
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[3]
LAUNCHER = REPO / 'harnesses' / 'openrouter' / 'pi-openrouter'
BUNDLED_SCRIPTS = (
    REPO / 'harnesses' / 'grok' / 'ensure-harness.sh',
    REPO / 't3-code' / 'harness-maintenance' / 'runtime' / 'ensure-harness.sh',
)


class PiOpenrouterLauncherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.node = self.root / 'node'
        self.node.write_text(
            '#!/bin/sh\n'
            'printf "GRAPHITI=%s\\n" "${HARNESS_GRAPHITI_UNAVAILABLE-unset}"\n'
            'printf "PI_OK\\n"\n'
        )
        self.node.chmod(self.node.stat().st_mode | stat.S_IEXEC)
        self.hexstrike = self.root / 'hexstrike-ai'
        self.hexstrike.mkdir()
        self.marker = self.root / 'preflight-ran'
        self.agent_dir = self.root / 'pi-home'

    def write_script(self, path, code, label):
        path.write_text(
            '#!/bin/sh\n'
            f'printf "%s\\n" "{label}"\n'
            f'printf "%s\\n" "{label}" > "{self.marker}"\n'
            f'exit {code}\n'
        )
        path.chmod(0o755)
        return path

    def launch(self, args=None, extra_env=None):
        env = os.environ.copy()
        for key in (
            'HARNESS_ENSURE',
            'HARNESS_ENSURE_SCRIPT',
            'HEXSTRIKE_ROOT',
            'HARNESS_GRAPHITI_UNAVAILABLE',
        ):
            env.pop(key, None)
        env.update({
            'NODE_BIN': str(self.node),
            'PI_CODING_AGENT_DIR': str(self.agent_dir),
        })
        if extra_env:
            env.update(extra_env)
        return subprocess.run(
            [str(LAUNCHER), *(args or ['--mode', 'rpc'])],
            capture_output=True, text=True, env=env)

    def test_default_discovery_uses_hexstrike_root_script(self):
        self.write_script(self.hexstrike / 'ensure-harness.sh', 0, 'default-ready')
        result = self.launch(extra_env={'HEXSTRIKE_ROOT': str(self.hexstrike)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, 'GRAPHITI=unset\nPI_OK\n')
        self.assertIn('default-ready', result.stderr)
        self.assertNotIn('default-ready', result.stdout)
        self.assertEqual(self.marker.read_text(), 'default-ready\n')

    def test_bundled_repo_scripts_are_not_used_as_the_default(self):
        for path in BUNDLED_SCRIPTS:
            self.assertTrue(path.is_file(), path)
        result = self.launch()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, 'GRAPHITI=unset\nPI_OK\n')
        self.assertFalse(self.marker.exists())

    def test_override_beats_hexstrike_root_default(self):
        self.write_script(self.hexstrike / 'ensure-harness.sh', 1, 'default-should-not-run')
        override = self.write_script(self.root / 'custom-ensure.sh', 0, 'override-ready')
        result = self.launch(extra_env={
            'HEXSTRIKE_ROOT': str(self.hexstrike),
            'HARNESS_ENSURE_SCRIPT': str(override),
        })
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('override-ready', result.stderr)
        self.assertNotIn('default-should-not-run', result.stderr)

    def test_disable_flag_skips_default_and_override(self):
        self.write_script(self.hexstrike / 'ensure-harness.sh', 1, 'default-should-not-run')
        override = self.write_script(self.root / 'custom-ensure.sh', 1, 'override-should-not-run')
        result = self.launch(extra_env={
            'HARNESS_ENSURE': '0',
            'HEXSTRIKE_ROOT': str(self.hexstrike),
            'HARNESS_ENSURE_SCRIPT': str(override),
        })
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, 'GRAPHITI=unset\nPI_OK\n')
        self.assertFalse(self.marker.exists())

    def test_missing_hexstrike_script_skips_preflight(self):
        result = self.launch(extra_env={'HEXSTRIKE_ROOT': str(self.hexstrike)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.marker.exists())

    def test_degraded_mode_sets_graphiti_unavailable_and_continues(self):
        self.write_script(self.hexstrike / 'ensure-harness.sh', 10, 'degraded')
        result = self.launch(extra_env={'HEXSTRIKE_ROOT': str(self.hexstrike)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, 'GRAPHITI=1\nPI_OK\n')
        self.assertIn('degraded', result.stderr)

    def test_ready_preflight_clears_graphiti_unavailable(self):
        self.write_script(self.hexstrike / 'ensure-harness.sh', 0, 'ready')
        result = self.launch(extra_env={
            'HEXSTRIKE_ROOT': str(self.hexstrike),
            'HARNESS_GRAPHITI_UNAVAILABLE': '1',
        })
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, 'GRAPHITI=unset\nPI_OK\n')

    def test_failure_propagates_and_does_not_start_pi(self):
        self.write_script(self.hexstrike / 'ensure-harness.sh', 1, 'hexstrike-down')
        result = self.launch(extra_env={'HEXSTRIKE_ROOT': str(self.hexstrike)})
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertIn('hexstrike-down', result.stderr)

    def test_utility_commands_skip_preflight(self):
        self.write_script(self.hexstrike / 'ensure-harness.sh', 1, 'should-not-run')
        env = {'HEXSTRIKE_ROOT': str(self.hexstrike)}
        for args in (['--version'], ['--list-models'], ['mcp', 'list'], ['--help']):
            with self.subTest(args=args):
                if self.marker.exists():
                    self.marker.unlink()
                result = self.launch(args=args, extra_env=env)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, 'GRAPHITI=unset\nPI_OK\n')
                self.assertFalse(self.marker.exists())


if __name__ == '__main__':
    unittest.main()
