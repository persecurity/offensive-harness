"""Check installation after a clone and preserve existing agent files."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

BASE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('install_skills', BASE / 'install-skills.py')
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class SkillInstallTests(unittest.TestCase):
    def test_clone_move_and_reinstall_without_original_home(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            clone = root / 'a clone with spaces'
            clone.mkdir()
            shutil.copy2(BASE / 'install-skills.py', clone)
            shutil.copytree(BASE / 'skills', clone / 'skills')
            home = root / 'new user'
            pi = home / 'custom pi/skills'
            cmd = [sys.executable, str(clone / 'install-skills.py'), '--home', str(home),
                   '--pi-skills', str(pi)]
            env = dict(os.environ, CODEX_HOME='/unused/codex', PI_CODING_AGENT_DIR='/unused/pi')
            first = json.loads(subprocess.check_output(cmd, env=env, text=True))
            self.assertTrue(all(x['status'] == 'installed' for x in first))
            targets = [home / '.grok/skills', home / '.codex/skills', pi]
            for target in targets:
                for source in (clone / 'skills').glob('offensive-*'):
                    destination = target / source.name
                    self.assertFalse(destination.is_symlink())
                    for original in source.rglob('*'):
                        if original.is_file():
                            link = destination / original.relative_to(source)
                            self.assertTrue(link.is_symlink())
                            self.assertFalse(os.path.isabs(os.readlink(link)))
                            self.assertEqual(link.read_bytes(), original.read_bytes())
            second = json.loads(subprocess.check_output(cmd, env=env, text=True))
            self.assertTrue(all(x['status'] == 'unchanged' for x in second))
            moved = root / 'moved clone'
            clone.rename(moved)
            cmd[1] = str(moved / 'install-skills.py')
            subprocess.check_output(cmd, env=env, text=True)
            for target in targets:
                self.assertEqual((target / 'offensive-cves/SKILL.md').read_bytes(),
                                 (moved / 'skills/offensive-cves/SKILL.md').read_bytes())

    def test_backup_old_directory_links_and_preserve_custom_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source/offensive-fixture'
            source.mkdir(parents=True)
            (source / 'SKILL.md').write_text('fixture')
            target = root / 'target'
            target.mkdir()
            original = root / 'original'
            original.mkdir()
            (original / 'SKILL.md').write_text('custom')
            destination = target / source.name
            destination.symlink_to(original, target_is_directory=True)
            report = installer.install(source.parent, [target])
            backup = Path(report[0]['backup'])
            self.assertNotIn(target, backup.parents)
            self.assertTrue(backup.is_symlink())
            self.assertEqual((original / 'SKILL.md').read_text(), 'custom')
            self.assertFalse(destination.is_symlink())
            (destination / 'local.txt').write_text('local data')
            report = installer.install(source.parent, [target])
            self.assertEqual((Path(report[0]['backup']) / 'local.txt').read_text(), 'local data')

    def test_dry_run_and_reject_source_links(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source/offensive-fixture'
            source.mkdir(parents=True)
            (source / 'SKILL.md').write_text('fixture')
            target = root / 'target'
            report = installer.install(source.parent, [target], dry_run=True)
            self.assertEqual(report[0]['status'], 'planned')
            self.assertFalse(target.exists())
            (source / 'external').symlink_to('/unavailable')
            with self.assertRaises(ValueError):
                installer.install(source.parent, [target])
            self.assertFalse(target.exists())


if __name__ == '__main__':
    unittest.main()
