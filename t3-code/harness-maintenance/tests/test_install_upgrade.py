"""Upgrade checks for managed runtime hashes, baseline compatibility, and --force."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

BASE = Path(__file__).resolve().parents[1]
REPO = BASE.parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


maintain = load('maintain', BASE / 'maintain.py')


def digest(data):
    if isinstance(data, str):
        data = data.encode()
    return hashlib.sha256(data).hexdigest()


def write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode())
    return path


class BaselineCompatibilityTests(unittest.TestCase):
    def test_known_hashes_accepts_string_null_and_lists(self):
        self.assertEqual(maintain.known_hashes('abc'), {'abc'})
        self.assertEqual(maintain.known_hashes(None), {None})
        self.assertEqual(maintain.known_hashes(['abc', None, 'def']), {'abc', None, 'def'})

    def test_shipped_baseline_keeps_upstream_and_prior_install_hashes(self):
        baseline = json.loads((BASE / 'baseline.json').read_text())
        expected = {
            '.env.example': {
                'c2178f0d873366b81c1342c2313156cf0fe60f7c4c5b4836ff3ca58c1c22db91',
                '99e92669efe05797794c881b471fcdfc95b8dc9a82fafa73c24f61d080a00d4a',
                'ccc90e62a42f0e522ae6717964e3f215bd53e0d7b8b3dbb65b1e4bcd3e71fdc2',
            },
            'strix_integration.py': {
                '4ba65d10e05a9d3c81abf178bb3fc322226376292c2f20f84de37c6e338354b1',
                'bd6c2c5ed098ea9d2bd0cffc6f11bcd4d59ec130f6131bc8911c212f21898dca',
                '1bdb3b5fd4813a963fa1aa1f30bd010492e00c1f610657c36462a8a57c4a2ba5',
            },
            'hexstrix/planning.py': {
                '3e26811351386a6561de43f7c22271a9ba0d6468d65ba4dad1d9e1ac606b4ad4',
                '49132f3ab88cf389b7dbe067a9b79679a268ff8532710cb477a77101c9a1512d',
            },
            'scripts/engagement.py': {
                'e3737fbf1051211b8446bb9ca9fd4a541d87dceede569dfe4c64823616f495e1',
                'b168072ed1772c35f91301ad51941ec4722361d50bdbfd853eacfdbc91df362b',
                '5ac1425483830b54d76f549c9c93dce9aea2d74f526b7a4b621d6c224274d865',
            },
            'tests/test_harness_runtime.py': {
                '1f5f7e117fc185e338f9846a53e8a7348186b14774886a09e8ac91a0a96d015f',
                'd8d444ccb8b87cb39a73c0bec437aa94e15f1f3d99c4c32aef5898ebbcdc14ef',
            },
            'tests/test_model_accounting.py': {
                None,
                'acb3ea645232209e30c7e26d2cea383662ace9a624e54cf5a584392386c1bad4',
            },
        }
        for relative, hashes in expected.items():
            self.assertTrue(hashes.issubset(maintain.known_hashes(baseline[relative])), relative)
        self.assertEqual(baseline['ensure-harness.sh'],
                         '424731ebf5ea3778e9bfbb7d5e549d432b0ab5d6b52ae70945abbb4434b68449')
        self.assertIsNone(baseline['scripts/validate-memory.py'])


class InstallUpgradeTests(unittest.TestCase):
    def fixture(self, directory):
        root = Path(directory) / 'hexstrike'
        runtime = Path(directory) / 'runtime'
        root.mkdir()
        runtime.mkdir()
        write(runtime / 'managed.txt', 'desired-v2\n')
        write(runtime / 'optional.txt', 'new-runtime\n')
        write(root / '.env', 'STRIX_LLM=fixture/model\nSECRET=keep-me\n')
        baseline = {
            'managed.txt': [digest('upstream\n'), digest('desired-v1\n')],
            'optional.txt': None,
        }
        return root, runtime, baseline

    def test_clean_upgrade_from_prior_known_hash(self):
        with tempfile.TemporaryDirectory() as directory:
            root, runtime, baseline = self.fixture(directory)
            write(root / 'managed.txt', 'desired-v1\n')
            changed, missing = maintain.inspect_managed_files(
                root, baseline=baseline, runtime_dir=runtime)
            self.assertEqual(changed, [])
            self.assertEqual(missing, [])
            result = maintain.install_runtime_files(
                root, baseline=baseline, runtime_dir=runtime)
            self.assertEqual((root / 'managed.txt').read_text(), 'desired-v2\n')
            self.assertEqual((root / 'optional.txt').read_text(), 'new-runtime\n')
            self.assertEqual(result['force_overwritten'], [])
            self.assertEqual((root / '.env').read_text(),
                             'STRIX_LLM=fixture/model\nSECRET=keep-me\n')

    def test_rejects_unrecognized_edits_and_lists_every_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root, runtime, baseline = self.fixture(directory)
            write(root / 'managed.txt', 'local-edit-a\n')
            write(root / 'optional.txt', 'local-edit-b\n')
            with self.assertRaises(RuntimeError) as raised:
                maintain.install_runtime_files(root, baseline=baseline, runtime_dir=runtime)
            message = str(raised.exception)
            self.assertIn('managed.txt', message)
            self.assertIn('optional.txt', message)
            self.assertIn('--force', message)
            self.assertEqual((root / 'managed.txt').read_text(), 'local-edit-a\n')
            self.assertEqual((root / 'optional.txt').read_text(), 'local-edit-b\n')
            self.assertFalse((root / '.harness-backups').exists())

    def test_force_backs_up_local_edits_and_leaves_env_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            root, runtime, baseline = self.fixture(directory)
            write(root / 'managed.txt', 'local-edit-a\n')
            write(root / 'optional.txt', 'local-edit-b\n')
            result = maintain.install_runtime_files(
                root, force=True, baseline=baseline, runtime_dir=runtime)
            self.assertEqual(sorted(result['force_overwritten']),
                             ['managed.txt', 'optional.txt'])
            self.assertEqual((root / 'managed.txt').read_text(), 'desired-v2\n')
            self.assertEqual((root / 'optional.txt').read_text(), 'new-runtime\n')
            self.assertEqual((root / '.env').read_text(),
                             'STRIX_LLM=fixture/model\nSECRET=keep-me\n')
            backup = Path(result['backup'])
            self.assertTrue(backup.is_dir())
            restored = {}
            for entry in result['manifest']:
                if entry.get('backup'):
                    restored[Path(entry['path']).name] = (backup / entry['backup']).read_text()
            self.assertEqual(restored['managed.txt'], 'local-edit-a\n')
            self.assertEqual(restored['optional.txt'], 'local-edit-b\n')
            self.assertNotIn('.env', restored)

    def test_single_string_and_null_baseline_entries_still_work(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'hexstrike'
            runtime = Path(directory) / 'runtime'
            root.mkdir()
            runtime.mkdir()
            write(runtime / 'kept.sh', 'desired-kept\n')
            write(runtime / 'added.py', 'desired-added\n')
            write(root / 'kept.sh', 'upstream-kept\n')
            baseline = {
                'kept.sh': digest('upstream-kept\n'),
                'added.py': None,
            }
            changed, missing = maintain.inspect_managed_files(
                root, baseline=baseline, runtime_dir=runtime)
            self.assertEqual(changed, [])
            self.assertEqual(missing, [])
            maintain.install_runtime_files(root, baseline=baseline, runtime_dir=runtime)
            self.assertEqual((root / 'kept.sh').read_text(), 'desired-kept\n')
            self.assertEqual((root / 'added.py').read_text(), 'desired-added\n')

            write(root / 'kept.sh', 'desired-kept\n')
            changed, missing = maintain.inspect_managed_files(
                root, baseline=baseline, runtime_dir=runtime)
            self.assertEqual(changed, [])
            self.assertEqual(missing, [])

    def test_prior_release_runtime_files_are_accepted_by_shipped_baseline(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            prior = {
                '.env.example': 'f5ffda5',
                'strix_integration.py': 'f5ffda5',
                'hexstrix/planning.py': 'f5ffda5',
                'scripts/engagement.py': 'f5ffda5',
                'tests/test_harness_runtime.py': 'f5ffda5',
                'tests/test_model_accounting.py': 'f5ffda5',
            }
            for relative, rev in prior.items():
                data = subprocess.check_output(
                    ['git', '-C', str(REPO), 'show',
                     f'{rev}:t3-code/harness-maintenance/runtime/{relative}'])
                write(root / relative, data)
            for relative in ['ensure-harness.sh', 'hexstrix/storage.py',
                             'scripts/validate-memory.py']:
                write(root / relative, (BASE / 'runtime' / relative).read_bytes())
            changed, missing = maintain.inspect_managed_files(root)
            self.assertEqual(changed, [])
            self.assertEqual(missing, [])


class InstallCliTests(unittest.TestCase):
    def test_help_documents_force_and_report_rejects_it(self):
        help_text = subprocess.check_output(
            [sys.executable, str(BASE / 'maintain.py'), '-h'], text=True)
        self.assertIn('--force', help_text)
        rejected = subprocess.run(
            [sys.executable, str(BASE / 'maintain.py'), 'report', '--force'],
            capture_output=True, text=True)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn('--force is only valid with install', rejected.stderr)


if __name__ == '__main__':
    unittest.main()
