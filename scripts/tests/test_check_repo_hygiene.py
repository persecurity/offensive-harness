"""Unit tests for the repository hygiene checker."""
from __future__ import annotations

import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "check_repo_hygiene.py"
REPO = Path(__file__).resolve().parents[2]


def load_checker():
    spec = importlib.util.spec_from_file_location("check_repo_hygiene", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


hygiene = load_checker()


def fake_openrouter_key() -> str:
    return "sk-or-v1-" + ("a" * 32)


def fake_openai_key() -> str:
    return "sk-" + ("b" * 40)


def fake_xai_key() -> str:
    return "xai-" + ("c" * 24)


def fake_github_pat() -> str:
    return "ghp_" + ("d" * 36)


def fake_github_fine_grained() -> str:
    return "github_pat_" + ("e" * 22) + "_" + ("f" * 20)


def fake_aws_key() -> str:
    return "AKIA" + ("A" * 16)


def fake_private_key_header() -> str:
    return "-----BEGIN " + "RSA PRIVATE KEY-----"


class ScanTextTests(unittest.TestCase):
    def test_educational_placeholders_and_regex_examples_are_ignored(self):
        text = "\n".join(
            [
                "OPENROUTER_API_KEY=sk-or-REPLACE_ME",
                "LLM_API_KEY=sk-or-REPLACE_ME",
                "gato enumerate -t ghp_TOKENHERE -r org/repo",
                "grep -E 'ghp_[A-Za-z0-9]{36}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9]{20,}'",
                "SECRET = re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----')",
                'grep -RIE "(BEGIN (RSA |DSA |EC )?PRIVATE KEY|api[_-]?key)" rootfs/',
                "SECRET=keep-me",
                "export PATH=/home/" + "user/bin:/usr/local/sbin",
                "cat /home/" + "runner/.credentials",
                "fopen(\"C:\\\\Users\\\\" + "dev\\\\Desktop\\\\desktop.ini\", \"r\");",
                "sudo gdb -ex \"source /home/<YOUR_USER>/tools/pwndbg/gdbinit.py\"",
                "find /home/ -name .kube",
            ]
        )
        self.assertEqual(hygiene.scan_text("fixture.md", text), [])

    def test_live_secret_shapes_are_reported(self):
        samples = {
            "openrouter": fake_openrouter_key(),
            "openai": fake_openai_key(),
            "xai": fake_xai_key(),
            "github": fake_github_pat(),
            "github_pat": fake_github_fine_grained(),
            "aws": fake_aws_key(),
            "private_key": fake_private_key_header(),
        }
        for label, token in samples.items():
            with self.subTest(label=label):
                findings = hygiene.scan_text("leak.txt", f"value={token}\n")
                self.assertTrue(findings, f"expected a finding for {label}")

    def test_personal_home_paths_are_reported(self):
        samples = [
            "/home/" + "alice/project",
            "/Users/" + "bob/Desktop/notes.txt",
            "C:\\Users\\" + "carol\\Documents\\file.txt",
            "C:/Users/" + "dave/Desktop",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                findings = hygiene.scan_text("paths.txt", sample)
                self.assertTrue(findings, f"expected a finding for {sample}")

    def test_generic_lab_home_paths_are_allowed(self):
        samples = [
            "/home/" + "user/bin",
            "/home/" + "dev/crash_analysis_lab",
            "/home/" + "runner/.ssh/id_rsa",
            "/home/" + "app/.aws/credentials",
            "/Users/" + "user/src",
            "C:\\Users\\" + "dev\\il_test.txt",
            "C:\\Users\\" + "...",
            "C:\\Users\\" + "Public\\winpeas.txt",
            "/home/" + "dev.",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.assertEqual(hygiene.scan_text("paths.txt", sample), [])


class EnvFileTests(unittest.TestCase):
    def test_env_templates_are_allowed_and_real_env_files_are_not(self):
        self.assertTrue(hygiene.is_env_template(".env.example"))
        self.assertTrue(hygiene.is_env_template("models/.env.example"))
        self.assertFalse(hygiene.is_tracked_env_file("models/.env.example"))
        self.assertTrue(hygiene.is_tracked_env_file(".env"))
        self.assertTrue(hygiene.is_tracked_env_file("models/.env"))
        self.assertTrue(hygiene.is_tracked_env_file("config/prod.env"))


class RepositoryScanTests(unittest.TestCase):
    def init_repo(self, directory: Path) -> None:
        subprocess.run(["git", "init"], cwd=directory, check=True, capture_output=True)
        subprocess.run(
            ["git", "config", "user.email", "ci@example.test"],
            cwd=directory,
            check=True,
            capture_output=True,
        )
        subprocess.run(
            ["git", "config", "user.name", "CI"],
            cwd=directory,
            check=True,
            capture_output=True,
        )

    def test_current_repository_passes(self):
        self.assertEqual(hygiene.check_repository(REPO), [])

    def test_tracked_env_file_and_secret_fail_the_scan(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.init_repo(root)
            (root / ".env.example").write_text("OPENROUTER_API_KEY=sk-or-REPLACE_ME\n")
            (root / ".env").write_text("OPENROUTER_API_KEY=" + fake_openrouter_key() + "\n")
            (root / "notes.md").write_text("token " + fake_github_pat() + "\n")
            (root / "local.txt").write_text("workspace /home/" + "alice/src\n")
            subprocess.run(["git", "add", "."], cwd=root, check=True, capture_output=True)
            findings = hygiene.check_repository(root)
            joined = "\n".join(findings)
            self.assertIn(".env: tracked .env file", joined)
            self.assertIn("notes.md:1: GitHub personal access token", joined)
            self.assertIn("hardcoded personal home path", joined)
            self.assertNotIn(".env.example", joined)

    def test_cli_exits_nonzero_when_findings_exist(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.init_repo(root)
            (root / "secret.txt").write_text(fake_aws_key() + "\n")
            subprocess.run(["git", "add", "."], cwd=root, check=True, capture_output=True)
            result = subprocess.run(
                ["python3", str(SCRIPT), "--root", str(root)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn("AWS access key ID", result.stdout)


if __name__ == "__main__":
    unittest.main()
