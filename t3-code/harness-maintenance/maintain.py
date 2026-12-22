#!/usr/bin/env python3
"""Install local service units and shared skill files; inspect public settings."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tomllib

HERE = Path(__file__).resolve().parent
T3 = HERE.parent
REPO = T3.parent
CANONICAL_SHARED = REPO / 'shared'
CANONICAL_SKILL = CANONICAL_SHARED / 'skills' / 'pentest-ops-brain'
PUBLIC_KEYS = {'HEXSTRIKE_RECON_MODEL', 'HEXSTRIKE_PLANNING_MODEL', 'STRIX_LLM',
               'GRAPHITI_MODEL', 'EMBEDDER_MODEL', 'GRAPHITI_PORT', 'HEXSTRIKE_SERVER'}


def shared_skill_dir():
    """Return the canonical pentest-ops-brain directory, with a legacy fallback."""
    if (CANONICAL_SKILL / 'SKILL.md').is_file():
        return CANONICAL_SKILL
    return HERE / 'shared-skill'


def resolve_root(root=None):
    if root is not None:
        return Path(root)
    raw = os.environ.get('HEXSTRIKE_ROOT', '').strip()
    if not raw:
        raise SystemExit(
            'Set HEXSTRIKE_ROOT to your HexStrike checkout '
            '(the directory that contains .env and start-hexstrike.sh).')
    return Path(raw).expanduser()


def settings(root=None):
    root = resolve_root(root)
    result = {}
    for line in (root / '.env').read_text().splitlines():
        match = re.match(r'^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*?)\s*$', line)
        if match and match[1] in PUBLIC_KEYS:
            result[match[1]] = match[2].strip().strip('"\'')
    for key in PUBLIC_KEYS:
        if key in os.environ:
            result[key] = os.environ[key]
    result.setdefault('GRAPHITI_MODEL', 'z-ai/glm-5.3-flash')
    result.setdefault('EMBEDDER_MODEL', 'bge-m3:567m')
    result.setdefault('GRAPHITI_PORT', '8001')
    result.setdefault('HEXSTRIKE_SERVER', 'http://127.0.0.1:8888')
    return result


def file_digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def known_hashes(expected):
    """Normalize a baseline.json entry to the set of accepted prior hashes.

    Entries may be a SHA-256 hex string, null (file was absent upstream), or a
    list of those values so upgrades can accept several known safe versions.
    """
    if expected is None or isinstance(expected, str):
        values = [expected]
    elif isinstance(expected, list):
        values = expected
    else:
        raise RuntimeError(f'Invalid baseline.json entry: {expected!r}')
    accepted = set()
    for item in values:
        if item is None or isinstance(item, str):
            accepted.add(item)
        else:
            raise RuntimeError(f'Invalid baseline.json entry: {expected!r}')
    return accepted


def inspect_managed_files(root, baseline=None, runtime_dir=None):
    """Return (changed, missing) managed paths relative to the HexStrike root."""
    root = Path(root)
    runtime_dir = Path(runtime_dir) if runtime_dir is not None else HERE / 'runtime'
    if baseline is None:
        baseline = json.loads((HERE / 'baseline.json').read_text())
    changed = []
    missing = []
    for relative, expected in baseline.items():
        path = root / relative
        source = runtime_dir / relative
        accepted = known_hashes(expected)
        desired = file_digest(source)
        if path.exists():
            actual = file_digest(path)
            if actual != desired and actual not in accepted:
                changed.append(relative)
        elif None not in accepted:
            missing.append(relative)
    return changed, missing


def check_managed_files(root, force=False, baseline=None, runtime_dir=None):
    """Refuse unknown local edits unless --force is set. Return drifted paths."""
    changed, missing = inspect_managed_files(root, baseline=baseline, runtime_dir=runtime_dir)
    if missing:
        raise RuntimeError('Expected source file is missing: ' + ', '.join(missing))
    if changed and not force:
        raise RuntimeError(
            'File changed since preparation: ' + ', '.join(changed) +
            '. Re-run maintain.py install --force to back up and replace these files.')
    return changed


def install_runtime_files(root, force=False, baseline=None, runtime_dir=None):
    """Check managed hashes, back up existing files, and copy the runtime tree.

    Existing .env is never read or written here. Every replaced file is copied
    into .harness-backups/ before it is overwritten.
    """
    root = Path(root)
    runtime_dir = Path(runtime_dir) if runtime_dir is not None else HERE / 'runtime'
    drifted = check_managed_files(root, force=force, baseline=baseline, runtime_dir=runtime_dir)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = root / '.harness-backups' / ('maintenance-' + stamp)
    backup.mkdir(parents=True, mode=0o700)
    manifest = []

    def preserve(path):
        path = Path(path)
        entry = {'path': str(path), 'existed': path.exists() or path.is_symlink()}
        if path.is_symlink():
            entry['link'] = os.readlink(path)
        elif path.exists():
            name = hashlib.sha256(str(path).encode()).hexdigest()
            shutil.copy2(path, backup / name)
            entry['backup'] = name
        manifest.append(entry)
        (backup / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')

    def replace_file(source, destination):
        preserve(destination)
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_name(destination.name + '.maintenance-tmp')
        shutil.copy2(source, temporary)
        os.replace(temporary, destination)

    for source in sorted(runtime_dir.rglob('*')):
        if source.is_file() and '__pycache__' not in source.parts:
            replace_file(source, root / source.relative_to(runtime_dir))
    force_overwritten = drifted if force else []
    return {
        'backup': backup,
        'manifest': manifest,
        'preserve': preserve,
        'force_overwritten': force_overwritten,
    }


def unit_text(component, root=None):
    root = resolve_root(root)
    # systemd expands percent specifiers even inside quoted strings.
    command = str(root / f'start-{component}.sh').replace('%', '%%').replace('"', '\\"')
    return f'''[Unit]
Description=T3 {component} service
After=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=simple
ExecStart="{command}"
Restart=on-failure
RestartSec=5
TimeoutStartSec=180
TimeoutStopSec=30
KillMode=control-group
UMask=0077
StandardOutput=journal
StandardError=journal
SyslogIdentifier=t3-{component}

[Install]
WantedBy=default.target
'''


def install(force=False):
    root = resolve_root()
    check_managed_files(root, force=force)
    database = root / 'hexstrix_data/workspace.sqlite3'
    if database.exists():
        with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db:
            active = db.execute("SELECT count(*) FROM runs WHERE status IN ('planning','running','cancelling')").fetchone()[0]
            if active:
                raise RuntimeError('Workspace has active work; service restart was not attempted')
    # Existing .env remains the source of model settings and secrets.
    before = settings()
    runtime_result = install_runtime_files(root, force=force)
    backup = runtime_result['backup']
    preserve = runtime_result['preserve']

    def link(source, destination):
        if destination.is_symlink() and destination.resolve() == source.resolve():
            return
        preserve(destination)
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_name(destination.name + '.maintenance-tmp')
        temporary.symlink_to(source)
        os.replace(temporary, destination)

    skill_dirs = {
        'grok': Path.home() / '.grok/skills/pentest-ops-brain',
        'pi': T3 / 'agent/skills/pentest-ops-brain',
        'codex': T3 / 'codex-skills/pentest-ops-brain',
    }
    skill = shared_skill_dir()
    for adapter, directory in skill_dirs.items():
        link(skill / 'SKILL.md', directory / 'SKILL.md')
        for name in ['strix.md', 'budget.md', 'maintenance.md']:
            link(skill / 'references' / name, directory / 'references' / name)
        link(HERE / 'adapters' / f'{adapter}-runtime.md', directory / 'references/runtime.md')

    # Synchronize MCP endpoints from the same public settings.
    values = settings()
    graph_url = f"http://127.0.0.1:{int(values['GRAPHITI_PORT'])}/mcp"
    pi_path = T3 / 'agent/mcp.json'
    pi = json.loads(pi_path.read_text())
    servers = pi.get('mcpServers', pi)
    servers['graphiti-memory']['url'] = graph_url
    servers['hexstrike-ai'].setdefault('env', {})['HEXSTRIKE_SERVER'] = values['HEXSTRIKE_SERVER']
    preserve(pi_path)
    pi_path.write_text(json.dumps(pi, ensure_ascii=False, indent=2) + '\n')
    for path in [Path.home() / '.grok/config.toml', Path.home() / '.codex/config.toml']:
        original = path.read_text()
        text = original
        for name, field, value in [('graphiti-memory', 'url', graph_url),
                                    ('hexstrike-ai.env', 'HEXSTRIKE_SERVER', values['HEXSTRIKE_SERVER'])]:
            pattern = rf'(^\[mcp_servers\.{re.escape(name)}\]\n)(.*?)(?=^\[|\Z)'
            def update(match):
                body = re.sub(rf'^{field}\s*=.*$', f'{field} = {json.dumps(value)}', match[2], flags=re.M)
                return match[1] + body
            text = re.sub(pattern, update, text, flags=re.M | re.S)
        tomllib.loads(text)
        if text != original:
            preserve(path)
            path.write_text(text)

    units = Path.home() / '.config/systemd/user'
    names = [('hexstrike', 't3-hexstrike-api'), ('graphiti', 't3-graphiti-mcp')]
    for component, name in names:
        unit = units / f'{name}.service'
        preserve(unit)
        unit.parent.mkdir(parents=True, exist_ok=True)
        unit.write_text(unit_text(component))
    subprocess.run(['systemctl', '--user', 'daemon-reload'], check=True)
    # Replace the earlier transient units with installed units of the same names.
    subprocess.run(['systemctl', '--user', 'stop', *(n for _, n in names)], check=True)
    # Failed transient units stay loaded until their failed state is reset.
    for _, name in names:
        subprocess.run(['systemctl', '--user', 'reset-failed', name],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if database.exists():
        with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as source, \
             sqlite3.connect(backup / 'workspace.sqlite3') as destination:
            source.backup(destination)
        os.chmod(backup / 'workspace.sqlite3', 0o600)
    subprocess.run(['systemctl', '--user', 'daemon-reload'], check=True)
    subprocess.run(['systemctl', '--user', 'enable', '--now', *(n for _, n in names)], check=True)
    assert before == settings(), 'Model settings changed during installation'
    result = {'backup': str(backup), 'models': before, 'installed': True,
              'force_overwritten': runtime_result['force_overwritten']}
    if runtime_result['force_overwritten']:
        result['force_overwritten_note'] = (
            'Local edits were backed up under .harness-backups/ before replacement.')
    print(json.dumps(result, indent=2))


def report():
    result = {'settings': settings(), 'services': {}, 'skills': {}}
    for unit in ['t3-hexstrike-api', 't3-graphiti-mcp']:
        result['services'][unit] = {
            command: subprocess.run(['systemctl', '--user', command, unit], capture_output=True,
                                    text=True).stdout.strip()
            for command in ['is-active', 'is-enabled']}
    for adapter, directory in [('grok', Path.home() / '.grok/skills/pentest-ops-brain'),
                                ('pi', T3 / 'agent/skills/pentest-ops-brain'),
                                ('codex', T3 / 'codex-skills/pentest-ops-brain')]:
        result['skills'][adapter] = {
            'shared': (directory / 'SKILL.md').resolve() == (shared_skill_dir() / 'SKILL.md').resolve(),
            'runtime': str((directory / 'references/runtime.md').resolve())}
    print(json.dumps(result, ensure_ascii=False, indent=2))


def metrics():
    path = resolve_root() / 'hexstrix_data/workspace.sqlite3'
    if not path.exists():
        print(json.dumps({'calls': [], 'coverage': 'HexStrike workspace analysis only'}))
        return
    with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True) as db:
        db.row_factory = sqlite3.Row
        rows = [dict(row) for row in db.execute('''SELECT model, provider, role, status,
            count(*) AS calls, sum(input_tokens) AS input_tokens,
            sum(output_tokens) AS output_tokens, sum(latency_ms) AS latency_ms
            FROM llm_calls GROUP BY model,provider,role,status''')]
        metadata = []
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='llm_call_metadata'").fetchone():
            metadata = [dict(row) for row in db.execute('''SELECT actual_model,
                count(*) AS calls, count(cost_usd) AS calls_with_cost,
                sum(cost_usd) AS reported_cost_usd
                FROM llm_call_metadata GROUP BY actual_model''')]
    print(json.dumps({'coverage': 'HexStrike workspace analysis only; excludes Grok, Codex, Graphiti and Strix calls',
                      'calls': rows, 'metadata': metadata,
                      'cost_note': 'Missing costs are unknown, not zero. Model aliases are not pinned versions.'}, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['install', 'report', 'metrics'])
    parser.add_argument('--force', action='store_true',
                        help='Back up and replace managed files whose hashes are not recognized.')
    args = parser.parse_args()
    if args.force and args.command != 'install':
        parser.error('--force is only valid with install')
    if args.command == 'install':
        install(force=args.force)
    else:
        {'report': report, 'metrics': metrics}[args.command]()
