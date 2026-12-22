"""Hosts, credentials, tunnels, Graphiti redaction, and Markdown export."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / 'fixtures'
SCRIPT = ROOT / 'scripts' / 'engagement.py'
SECRET = 'lab-only-secret-value-do-not-sync'


class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = Path(self.temp.name) / 'state.sqlite'
        self.cli('init', '--id', 'lab', '--scope', 'lab.test')

    def cli(self, *args, ok=True, raw=False, stdin=None):
        env = {**os.environ, 'PYTHONPATH': os.pathsep.join(
            [str(FIXTURES), str(ROOT), os.environ.get('PYTHONPATH', '')])}
        result = subprocess.run(
            [sys.executable, str(SCRIPT), '--db', str(self.db), *args],
            text=True, capture_output=True, env=env, input=stdin)
        self.assertEqual(result.returncode, 0 if ok else 2, result.stderr)
        if not ok:
            return result.stderr
        if raw:
            return result.stdout
        return json.loads(result.stdout)

    def test_legacy_database_migrates_new_tables(self):
        legacy = Path(self.temp.name) / 'legacy.sqlite'
        with sqlite3.connect(legacy) as conn:
            conn.executescript('''
              CREATE TABLE engagements (
                id TEXT PRIMARY KEY, group_id TEXT UNIQUE NOT NULL, scope_json TEXT NOT NULL,
                created_at TEXT NOT NULL);
              INSERT INTO engagements VALUES('old','old','["lab.test"]','2020-01-01T00:00:00+00:00');
            ''')
        env = {**os.environ, 'PYTHONPATH': os.pathsep.join([str(FIXTURES), str(ROOT)])}
        result = subprocess.run(
            [sys.executable, str(SCRIPT), '--db', str(legacy), 'host', '--engagement', 'old', 'list'],
            text=True, capture_output=True, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), [])
        with sqlite3.connect(legacy) as conn:
            names = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertTrue({'hosts', 'credentials', 'tunnels'} <= names)

    def test_host_credential_and_tunnel_crud(self):
        host = self.cli('host', '--engagement', 'lab', 'add', '--id', 'dc01',
                        '--address', '10.0.0.10', '--hostname', 'dc01.lab.test',
                        '--os', 'windows', '--role', 'dc', '--domain', 'lab.test',
                        '--status', 'up', '--notes', 'lab fixture')
        self.assertEqual(host['address'], '10.0.0.10')
        updated = self.cli('host', '--engagement', 'lab', 'update', '--id', 'dc01', '--status', 'owned')
        self.assertEqual(updated['status'], 'owned')
        self.assertEqual(self.cli('host', '--engagement', 'lab', 'list')[0]['id'], 'dc01')

        cred = self.cli('credential', '--engagement', 'lab', 'add', '--id', 'adm',
                        '--username', 'administrator', '--domain', 'lab.test',
                        '--secret-type', 'password', '--secret-stdin',
                        '--source', 'lab', '--host-ref', 'dc01', stdin=SECRET)
        self.assertEqual(cred['secret_value'], '[REDACTED]')
        listed = self.cli('credential', '--engagement', 'lab', 'list')
        self.assertEqual(listed[0]['secret_value'], '[REDACTED]')
        revealed = self.cli('credential', '--engagement', 'lab', 'list', '--reveal')
        self.assertEqual(revealed[0]['secret_value'], SECRET)
        self.cli('credential', '--engagement', 'lab', 'update', '--id', 'adm', '--notes', 'rotated')
        self.assertEqual(self.cli('credential', '--engagement', 'lab', 'list')[0]['notes'], 'rotated')

        tunnel = self.cli('tunnel', '--engagement', 'lab', 'add', '--id', 'pivot1',
                          '--tool', 'ligolo-ng', '--local-endpoint', '127.0.0.1:11601',
                          '--remote-endpoint', '10.0.0.10:11601', '--pivot-host', 'dc01',
                          '--status', 'active')
        self.assertEqual(tunnel['tool'], 'ligolo-ng')
        self.cli('tunnel', '--engagement', 'lab', 'update', '--id', 'pivot1', '--status', 'closed')
        self.assertEqual(self.cli('tunnel', '--engagement', 'lab', 'list')[0]['status'], 'closed')

    def test_rejects_argv_and_empty_input_without_echo(self):
        args = ('credential', '--engagement', 'lab', 'add', '--id', 'test',
                '--username', 'demo', '--secret-type', 'password')
        error = self.cli(*args, '--secret-value', SECRET, ok=False)
        self.assertNotIn(SECRET, error)
        self.assertIn('--secret-stdin', error)
        self.cli(*args, '--secret-stdin', stdin='', ok=False)

    def test_blocks_secrets_in_free_text_and_legacy_rows(self):
        payload = Path(self.temp.name) / 'data.json'
        payload.write_text(json.dumps({'episode_body': 'demo ' + SECRET}))
        queue = ('queue', '--engagement', 'lab', '--tool', 'add_memory',
                 '--arguments-file', str(payload))
        self.cli(*queue)
        self.cli('credential', '--engagement', 'lab', 'add', '--id', 'test',
                 '--username', 'demo', '--secret-type', 'password', '--secret-stdin',
                 stdin=SECRET + '\n')
        payload.write_text(json.dumps({'nested': [{'note': 'value ' + SECRET}]}))
        for args in (queue, ('outbox', '--engagement', 'lab')):
            error = self.cli(*args, ok=False)
            self.assertIn('stored credential', error)
            self.assertNotIn(SECRET, error)
        with sqlite3.connect(self.db) as conn:
            self.assertEqual(conn.execute('SELECT count(*) FROM outbox').fetchone()[0], 1)

    def test_graphiti_outbox_and_events_never_emit_raw_secrets(self):
        self.cli('credential', '--engagement', 'lab', 'add', '--id', 'adm',
                 '--username', 'administrator', '--secret-type', 'password',
                 '--secret-stdin', stdin=SECRET)
        payload = Path(self.temp.name) / 'payload.json'
        payload.write_text(json.dumps({
            'name': 'credential-note',
            'episode_body': 'Stored a lab credential locally.',
            'secret_value': SECRET,
            'nested': {'password': SECRET},
        }))
        self.cli('queue', '--engagement', 'lab', '--tool', 'add_memory',
                 '--arguments-file', str(payload))
        rows = self.cli('outbox', '--engagement', 'lab')
        encoded = json.dumps(rows)
        self.assertNotIn(SECRET, encoded)
        arguments = json.loads(rows[0]['arguments_json'])
        self.assertEqual(arguments['secret_value'], '[REDACTED]')
        self.assertEqual(arguments['nested']['password'], '[REDACTED]')
        with sqlite3.connect(self.db) as conn:
            events = ' '.join(row[0] for row in conn.execute('SELECT payload_json FROM events'))
            outbox = ' '.join(row[0] for row in conn.execute('SELECT arguments_json FROM outbox'))
        self.assertNotIn(SECRET, events)
        self.assertNotIn(SECRET, outbox)
        status = json.dumps(self.cli('status', '--engagement', 'lab'))
        self.assertNotIn(SECRET, status)

    def test_markdown_export_includes_inventory_and_redacts_secrets(self):
        self.cli('host', '--engagement', 'lab', 'add', '--id', 'web01', '--address', '10.0.0.20',
                 '--os', 'linux', '--role', 'web', '--status', 'up')
        self.cli('record', '--engagement', 'lab', '--finding', 'f1', '--hypothesis', 'reflected input',
                 '--status', 'observed', '--evidence', 'evidence/response.txt')
        self.cli('tunnel', '--engagement', 'lab', 'add', '--id', 't1', '--tool', 'ssh',
                 '--local-endpoint', '127.0.0.1:1080', '--status', 'active')
        self.cli('tunnel', '--engagement', 'lab', 'add', '--id', 't0', '--tool', 'chisel',
                 '--status', 'closed')
        self.cli('credential', '--engagement', 'lab', 'add', '--id', 'svc',
                 '--username', 'svc', '--secret-type', 'token', '--secret-stdin', stdin=SECRET)
        output = Path(self.temp.name) / 'report.md'
        result = self.cli('export', '--engagement', 'lab', '--format', 'md', '--output', str(output))
        self.assertEqual(result['format'], 'md')
        report = output.read_text()
        self.assertIn('# Engagement report: lab', report)
        self.assertIn('lab.test', report)
        self.assertIn('web01', report)
        self.assertIn('reflected input', report)
        self.assertIn('evidence/response.txt', report)
        self.assertIn('### Active', report)
        self.assertIn('t1', report)
        self.assertIn('### Historical', report)
        self.assertIn('t0', report)
        self.assertIn('[REDACTED]', report)
        self.assertNotIn(SECRET, report)
        stdout = self.cli('export', '--engagement', 'lab', '--format', 'md', raw=True)
        self.assertIn('## Credentials (redacted)', stdout)
        self.assertNotIn(SECRET, stdout)


if __name__ == '__main__':
    unittest.main()
