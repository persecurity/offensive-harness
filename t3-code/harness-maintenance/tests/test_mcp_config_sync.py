"""Optional and custom-located client MCP configs during maintain.py install."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

BASE = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


maintain = load('maintain', BASE / 'maintain.py')

GRAPH_URL = 'http://127.0.0.1:8001/mcp'
HEXSTRIKE_SERVER = 'http://127.0.0.1:8888'

PI_FIXTURE = {
    'mcpServers': {
        'graphiti-memory': {'url': 'http://127.0.0.1:9/mcp'},
        'hexstrike-ai': {'env': {'HEXSTRIKE_SERVER': 'http://127.0.0.1:9'}},
    }
}

TOML_FIXTURE = '''[mcp_servers.graphiti-memory]
url = "http://127.0.0.1:9/mcp"

[mcp_servers.hexstrike-ai.env]
HEXSTRIKE_SERVER = "http://127.0.0.1:9"
'''


def write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data if isinstance(data, str) else json.dumps(data, indent=2) + '\n')
    return path


class PreserveRecorder:
    def __init__(self, backup):
        self.backup = Path(backup)
        self.backup.mkdir(parents=True, exist_ok=True)
        self.entries = []

    def __call__(self, path):
        path = Path(path)
        entry = {'path': str(path), 'existed': path.exists()}
        if path.exists():
            name = hashlib.sha256(str(path).encode()).hexdigest()
            shutil.copy2(path, self.backup / name)
            entry['backup'] = name
        self.entries.append(entry)


class McpConfigSyncTests(unittest.TestCase):
    def test_default_path_and_env_override(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop('PI_MCP_JSON', None)
            path, explicit = maintain.resolve_pi_mcp_json()
            self.assertEqual(path, maintain.default_pi_mcp_json())
            self.assertFalse(explicit)
        with tempfile.TemporaryDirectory() as directory:
            custom = Path(directory) / 'private' / 'mcp.json'
            with mock.patch.dict(os.environ, {'PI_MCP_JSON': str(custom)}):
                path, explicit = maintain.resolve_pi_mcp_json()
                self.assertEqual(path, custom)
                self.assertTrue(explicit)
            override = Path(directory) / 'cli-mcp.json'
            path, explicit = maintain.resolve_pi_mcp_json(override)
            self.assertEqual(path, override)
            self.assertTrue(explicit)

    def test_missing_default_and_client_configs_are_skipped(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory) / 'home'
            home.mkdir()
            missing_pi = Path(directory) / 'clone' / 't3-code' / 'agent' / 'mcp.json'
            preserve = PreserveRecorder(Path(directory) / 'backup')
            result = maintain.sync_client_mcp_configs(
                GRAPH_URL, HEXSTRIKE_SERVER, preserve,
                pi_path=missing_pi, pi_explicit=False, home=home)
            self.assertEqual(result['updated'], [])
            self.assertEqual(result['skipped'], [
                str(missing_pi),
                str(home / '.grok/config.toml'),
                str(home / '.codex/config.toml'),
            ])
            self.assertEqual(preserve.entries, [])
            self.assertFalse(missing_pi.exists())

    def test_pi_mcp_json_env_updates_custom_file(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory) / 'home'
            home.mkdir()
            custom = write(Path(directory) / 'env-mcp.json', PI_FIXTURE)
            preserve = PreserveRecorder(Path(directory) / 'backup')
            with mock.patch.dict(os.environ, {'PI_MCP_JSON': str(custom)}):
                pi_path, explicit = maintain.resolve_pi_mcp_json()
                result = maintain.sync_client_mcp_configs(
                    GRAPH_URL, HEXSTRIKE_SERVER, preserve,
                    pi_path=pi_path, pi_explicit=explicit, home=home)
            self.assertTrue(explicit)
            self.assertEqual(result['updated'], [str(custom)])
            updated = json.loads(custom.read_text())
            self.assertEqual(updated['mcpServers']['graphiti-memory']['url'], GRAPH_URL)
            self.assertEqual(
                updated['mcpServers']['hexstrike-ai']['env']['HEXSTRIKE_SERVER'],
                HEXSTRIKE_SERVER)
            self.assertTrue(preserve.entries[0].get('backup'))

    def test_custom_pi_mcp_json_updates_endpoints_and_creates_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory) / 'home'
            home.mkdir()
            custom = write(Path(directory) / 'private' / 'mcp.json', PI_FIXTURE)
            original = custom.read_text()
            preserve = PreserveRecorder(Path(directory) / 'backup')
            result = maintain.sync_client_mcp_configs(
                GRAPH_URL, HEXSTRIKE_SERVER, preserve,
                pi_path=custom, pi_explicit=True, home=home)
            self.assertEqual(result['updated'], [str(custom)])
            self.assertIn(str(home / '.grok/config.toml'), result['skipped'])
            self.assertIn(str(home / '.codex/config.toml'), result['skipped'])
            updated = json.loads(custom.read_text())
            self.assertEqual(updated['mcpServers']['graphiti-memory']['url'], GRAPH_URL)
            self.assertEqual(
                updated['mcpServers']['hexstrike-ai']['env']['HEXSTRIKE_SERVER'],
                HEXSTRIKE_SERVER)
            self.assertEqual(len(preserve.entries), 1)
            backup_name = preserve.entries[0]['backup']
            self.assertEqual((preserve.backup / backup_name).read_text(), original)

    def test_existing_toml_configs_are_updated_and_backed_up(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory) / 'home'
            grok = write(home / '.grok/config.toml', TOML_FIXTURE)
            codex = write(home / '.codex/config.toml', TOML_FIXTURE)
            missing_pi = Path(directory) / 'missing-mcp.json'
            preserve = PreserveRecorder(Path(directory) / 'backup')
            result = maintain.sync_client_mcp_configs(
                GRAPH_URL, HEXSTRIKE_SERVER, preserve,
                pi_path=missing_pi, pi_explicit=False, home=home)
            self.assertEqual(result['skipped'], [str(missing_pi)])
            self.assertEqual(result['updated'], [str(grok), str(codex)])
            for path in (grok, codex):
                text = path.read_text()
                self.assertIn(f'url = "{GRAPH_URL}"', text)
                self.assertIn(f'HEXSTRIKE_SERVER = "{HEXSTRIKE_SERVER}"', text)
            self.assertEqual(len(preserve.entries), 2)

    def test_explicit_missing_pi_mcp_json_fails_clearly(self):
        missing = Path('/tmp/does-not-exist-pi-mcp.json')
        with self.assertRaises(SystemExit) as raised:
            maintain.require_explicit_pi_mcp_json(missing, True)
        self.assertIn('Pi MCP config does not exist', str(raised.exception))
        self.assertIn(str(missing), str(raised.exception))
        maintain.require_explicit_pi_mcp_json(missing, False)

    def test_install_rejects_missing_explicit_path_before_runtime_copy(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'hexstrike'
            root.mkdir()
            write(root / '.env', 'STRIX_LLM=fixture/model\n')
            missing = Path(directory) / 'no-such-mcp.json'
            env = dict(os.environ, HEXSTRIKE_ROOT=str(root), PI_MCP_JSON=str(missing))
            with mock.patch.dict(os.environ, env, clear=False), \
                 mock.patch.object(maintain, 'install_runtime_files') as runtime, \
                 mock.patch.object(maintain, 'check_managed_files') as check:
                with self.assertRaises(SystemExit) as raised:
                    maintain.install()
            self.assertIn(str(missing), str(raised.exception))
            runtime.assert_not_called()
            check.assert_not_called()


class McpConfigCliTests(unittest.TestCase):
    def test_help_documents_pi_mcp_json_and_report_rejects_it(self):
        help_text = subprocess.check_output(
            [sys.executable, str(BASE / 'maintain.py'), '-h'], text=True)
        self.assertIn('--pi-mcp-json', help_text)
        rejected = subprocess.run(
            [sys.executable, str(BASE / 'maintain.py'), 'report',
             '--pi-mcp-json', '/tmp/mcp.json'],
            capture_output=True, text=True)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn('--pi-mcp-json is only valid with install', rejected.stderr)


if __name__ == '__main__':
    unittest.main()
