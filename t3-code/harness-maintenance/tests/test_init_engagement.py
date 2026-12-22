"""Workspace bootstrapper creates a T3-ready engagement directory."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / 'scripts' / 'init-engagement.sh'
CANONICAL_AGENTS = REPO / 'shared' / 'AGENTS.md'
FIXTURES = REPO / 't3-code' / 'harness-maintenance' / 'runtime' / 'tests' / 'fixtures'
RUNTIME = REPO / 't3-code' / 'harness-maintenance' / 'runtime'


class InitEngagementTests(unittest.TestCase):
    def run_init(self, *args, cwd=None, extra_env=None):
        env = os.environ.copy()
        env['PYTHONPATH'] = os.pathsep.join(
            [str(FIXTURES), str(RUNTIME), env.get('PYTHONPATH', '')])
        if extra_env:
            env.update(extra_env)
        return subprocess.run(
            [str(SCRIPT), *args], capture_output=True, text=True, cwd=cwd, env=env)

    def test_creates_workspace_links_canonical_prompt_and_initializes_state(self):
        with tempfile.TemporaryDirectory() as directory:
            runs = Path(directory) / 'runs'
            result = self.run_init('lab-one', '--scope', 'lab.test',
                                   extra_env={'RUNS_ROOT': str(runs)})
            self.assertEqual(result.returncode, 0, result.stderr)
            workspace = Path(result.stdout.strip())
            self.assertEqual(workspace, runs / 'lab-one')
            self.assertTrue(workspace.is_dir())
            agents = workspace / 'AGENTS.md'
            self.assertTrue(agents.is_symlink() or agents.is_file())
            self.assertEqual(agents.resolve(), CANONICAL_AGENTS.resolve())
            self.assertEqual(agents.read_bytes(), CANONICAL_AGENTS.read_bytes())
            self.assertTrue((workspace / 'engagement.sqlite').is_file())
            self.assertIn('penetration tester', agents.read_text())

    def test_rejects_missing_scope_and_invalid_id(self):
        missing = self.run_init('lab-one')
        self.assertEqual(missing.returncode, 2)
        invalid = self.run_init('../escape', '--scope', 'lab.test')
        self.assertEqual(invalid.returncode, 2)

    def test_invalid_scope_leaves_no_files_and_existing_workspace_is_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {'RUNS_ROOT': directory}
            workspace = Path(directory) / 'lab'
            result = self.run_init('lab', '--scope', 'ok', '--scope', '  ', extra_env=env)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(workspace.exists())
            workspace.mkdir()
            agents = workspace / 'AGENTS.md'
            agents.write_text('local instructions')
            result = self.run_init('lab', '--scope', 'ok', extra_env=env)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(agents.is_symlink())
            self.assertEqual(agents.read_text(), 'local instructions')
            self.assertFalse((workspace / 'engagement.sqlite').exists())

    def test_runs_directory_is_gitignored(self):
        ignored = subprocess.run(
            ['git', 'check-ignore', '-q', 'runs/lab-one/engagement.sqlite'],
            cwd=REPO)
        self.assertEqual(ignored.returncode, 0)


if __name__ == '__main__':
    unittest.main()
