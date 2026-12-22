#!/usr/bin/env python3
"""Fail if tracked files contain live secrets, .env files, or personal home paths.

The scanner is intentionally strict about credential *shapes* and lenient about
educational placeholders, skill-pack regex examples, and generic lab usernames
such as /home/user or /home/dev.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import re
import subprocess
import sys


PLACEHOLDER_MARKERS = (
    "REPLACE_ME",
    "TOKENHERE",
    "EXAMPLE",
    "PLACEHOLDER",
    "YOUR_",
    "CHANGEME",
    "CHANGE_ME",
    "DUMMY",
    "FAKE",
    "SAMPLE",
    "REDACTED",
    "KEEP-ME",
)

GENERIC_HOME_USERS = {
    "user",
    "username",
    "youruser",
    "your_user",
    "runner",
    "app",
    "ubuntu",
    "kali",
    "linux",
    "vagrant",
    "admin",
    "guest",
    "public",
    "default",
    "dev",
    "example",
    "test",
    "lab",
    "student",
    "trainee",
}

SECRET_PATTERNS = (
    ("OpenRouter API key", re.compile(r"\bsk-or-v1-[A-Za-z0-9_-]{20,}\b")),
    ("OpenAI API key", re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b")),
    ("xAI API key", re.compile(r"\bxai-[A-Za-z0-9]{20,}\b")),
    ("GitHub personal access token", re.compile(r"\bghp_[A-Za-z0-9]{36}\b")),
    ("GitHub fine-grained token", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("AWS access key ID", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    (
        "private key header",
        re.compile(
            r"-----BEGIN (?:RSA |OPENSSH |EC |DSA |ENCRYPTED )?PRIVATE KEY-----"
        ),
    ),
)

HOME_PATH = re.compile(
    r"(?:/home/|/Users/|C:[\\/]+Users[\\/]+)(?P<name>[^/\\\s'\"`<>|*]+)"
)


def is_env_template(path: str) -> bool:
    name = Path(path).name
    return name == ".env.example" or name.endswith(".env.example")


def is_tracked_env_file(path: str) -> bool:
    name = Path(path).name
    if is_env_template(path):
        return False
    return name == ".env" or name.endswith(".env")


def looks_like_placeholder(value: str) -> bool:
    upper = value.upper()
    return any(marker in upper for marker in PLACEHOLDER_MARKERS)


def is_generic_home_user(name: str) -> bool:
    cleaned = name.strip().rstrip("\\/")
    if not cleaned or set(cleaned) <= {"."}:
        return True
    if cleaned.startswith("<") or cleaned.endswith(">"):
        return True
    return cleaned.lower() in GENERIC_HOME_USERS


def scan_text(path: str, text: str) -> list[str]:
    findings: list[str] = []
    for line_number, line in enumerate(text.splitlines(), start=1):
        for label, pattern in SECRET_PATTERNS:
            for match in pattern.finditer(line):
                token = match.group(0)
                if looks_like_placeholder(token):
                    continue
                findings.append(f"{path}:{line_number}: {label}")
        for match in HOME_PATH.finditer(line):
            name = match.group("name")
            if is_generic_home_user(name):
                continue
            findings.append(
                f"{path}:{line_number}: hardcoded personal home path ({match.group(0)})"
            )
    return findings


def tracked_files(root: Path) -> list[str]:
    result = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"],
        check=True,
        capture_output=True,
    )
    return [entry for entry in result.stdout.decode("utf-8").split("\0") if entry]


def read_text(path: Path) -> str | None:
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if b"\0" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("utf-8", errors="replace")


def check_repository(root: Path) -> list[str]:
    findings: list[str] = []
    for relative in tracked_files(root):
        if is_tracked_env_file(relative):
            findings.append(f"{relative}: tracked .env file")
            continue
        text = read_text(root / relative)
        if text is None:
            continue
        findings.extend(scan_text(relative, text))
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Repository root to scan (defaults to the parent of scripts/).",
    )
    args = parser.parse_args(argv)
    findings = check_repository(args.root.resolve())
    if findings:
        print("Repository hygiene check failed:")
        for finding in findings:
            print(f"  {finding}")
        return 1
    print("Repository hygiene check passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
