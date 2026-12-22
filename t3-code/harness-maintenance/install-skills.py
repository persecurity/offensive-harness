#!/usr/bin/env python3
"""Install repository skills as file links in the agent directories."""
import argparse
import datetime
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import uuid

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
CANONICAL_SKILLS = REPO / 'shared' / 'skills'


def skill_source():
    """Install from the canonical shared skill pack when it is present."""
    if CANONICAL_SKILLS.is_dir():
        return CANONICAL_SKILLS
    return HERE / 'skills'


def skill_files(source):
    result = {}
    for directory in sorted(source.glob('offensive-*')):
        if not directory.is_dir() or not (directory / 'SKILL.md').is_file():
            continue
        files = []
        for path in sorted([directory, *directory.rglob('*')]):
            if path.is_symlink():
                raise ValueError(f'The repository source must contain regular files: {path}')
            if path.is_file():
                files.append(path.relative_to(directory))
        result[directory.name] = files
    if not result:
        raise ValueError(f'No offensive-* skills found in {source}')
    return result


def current(source, destination, files):
    if destination.is_symlink() or not destination.is_dir():
        return False
    actual = {p.relative_to(destination) for p in destination.rglob('*') if not p.is_dir()}
    if actual != set(files):
        return False
    return all((destination / path).is_symlink()
               and (destination / path).resolve() == (source / path).resolve()
               for path in files)


def install(source, targets, dry_run=False):
    source = source.resolve()
    skills = skill_files(source)
    # Keep target paths lexical: a target skill can be an old directory link.
    targets = list(dict.fromkeys(Path(os.path.abspath(p.expanduser())) for p in targets))
    for target in targets:
        if source == target or source in target.parents or target in source.parents:
            raise ValueError(f'The target overlaps the repository source: {target}')
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:8]
    report = []
    for target in targets:
        for name, files in skills.items():
            src, dst = source / name, target / name
            if current(src, dst, files):
                report.append({'path': str(dst), 'status': 'unchanged'})
                continue
            entry = {'path': str(dst), 'status': 'planned' if dry_run else 'installed'}
            exists = dst.exists() or dst.is_symlink()
            backup = target.parent / '.skill-install-backups' / target.name / stamp / name
            if exists:
                entry['backup'] = str(backup)
            if not dry_run:
                target.mkdir(parents=True, exist_ok=True)
                temporary = Path(tempfile.mkdtemp(prefix='.skill-install-', dir=target))
                moved = False
                try:
                    for relative in files:
                        link = temporary / relative
                        link.parent.mkdir(parents=True, exist_ok=True)
                        link.symlink_to(os.path.relpath(src / relative, start=(dst / relative).parent))
                    if exists:
                        backup.parent.mkdir(parents=True, exist_ok=True)
                        dst.rename(backup)
                        moved = True
                    temporary.rename(dst)
                except BaseException:
                    if moved and not dst.exists() and not dst.is_symlink():
                        backup.rename(dst)
                    raise
                finally:
                    if temporary.exists():
                        shutil.rmtree(temporary)
            report.append(entry)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, help='Use this agent home instead of the current user home.')
    parser.add_argument('--grok-skills', type=Path, help='Override the Grok skills directory.')
    parser.add_argument('--codex-skills', type=Path, help='Override the Codex skills directory.')
    parser.add_argument('--pi-skills', type=Path, action='append', help='Override Pi targets; repeat for multiple directories.')
    parser.add_argument('--dry-run', action='store_true', help='Show changes without any file writes.')
    args = parser.parse_args()
    home = (args.home or Path.home()).expanduser().absolute()
    codex = home / '.codex'
    pi = home / '.pi/agent'
    if args.home is None:
        codex = Path(os.environ.get('CODEX_HOME') or str(codex)).expanduser().absolute()
        pi = Path(os.environ.get('PI_CODING_AGENT_DIR') or str(pi)).expanduser().absolute()
    targets = [args.grok_skills or home / '.grok/skills',
               args.codex_skills or codex / 'skills']
    targets.extend(args.pi_skills or [pi / 'skills', HERE.parent / 'agent/skills',
                                     home / '.t3/userdata/pi-openrouter/skills'])
    try:
        report = install(skill_source(), targets, args.dry_run)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
