#!/usr/bin/env python3
"""Explicit transactional state and durable Graphiti outbox per engagement."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from datetime import datetime, timezone
from uuid import uuid4

# Direct execution places scripts/, rather than the harness root, on sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

DEFAULT_DB = Path(__file__).resolve().parents[1] / '.run' / 'engagements.sqlite'
_privacy_spec = importlib.util.spec_from_file_location('memory_privacy', Path(__file__).with_name('validate-memory.py'))
_privacy = importlib.util.module_from_spec(_privacy_spec)
_privacy_spec.loader.exec_module(_privacy)

STATUSES = ('hypothesis', 'observed', 'reproduced', 'confirmed', 'rejected')
SECRET_TYPES = ('password', 'ntlm', 'kerberos_ticket', 'token', 'ssh_key', 'other')
TUNNEL_TOOLS = ('ligolo-ng', 'chisel', 'ssh', 'other')
ACTIVE_TUNNEL_STATUSES = ('active', 'up', 'open', 'running')
REDACTED = '[REDACTED]'
SECRET_KEYS = {
    'secret_value', 'password', 'passwd', 'ntlm', 'hash', 'ticket', 'token',
    'private_key', 'ssh_key', 'api_key', 'access_token', 'refresh_token',
    'authorization', 'cookie', 'cookies', 'client_secret',
}


def now():
    return datetime.now(timezone.utc).isoformat()


def valid_id(value):
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}', value):
        raise ValueError('id/group must be 1–100 letters, digits, underscores or hyphens')
    return value


def budget_ledger(db_path):
    from strix_budget import BudgetLedger
    return BudgetLedger(os.environ.get('STRIX_BUDGET_ROOT') or Path(db_path).parent)


def redact_secrets(value):
    """Return a copy of value with credential material replaced by [REDACTED]."""
    if isinstance(value, dict):
        redacted = {}
        for key, item in value.items():
            if str(key).lower().replace('-', '_') in SECRET_KEYS and item not in (None, '', REDACTED):
                redacted[key] = REDACTED
            else:
                redacted[key] = redact_secrets(item)
        return redacted
    if isinstance(value, list):
        return [redact_secrets(item) for item in value]
    return value


def contains_raw_secret(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if str(key).lower().replace('-', '_') in SECRET_KEYS and item not in (None, '', REDACTED):
                return True
            if contains_raw_secret(item):
                return True
        return False
    if isinstance(value, list):
        return any(contains_raw_secret(item) for item in value)
    return False


def migrate(conn):
    conn.executescript('''
      CREATE TABLE IF NOT EXISTS engagements (
        id TEXT PRIMARY KEY, group_id TEXT UNIQUE NOT NULL, scope_json TEXT NOT NULL,
        created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS findings (
        engagement_id TEXT NOT NULL REFERENCES engagements(id), id TEXT NOT NULL,
        hypothesis TEXT NOT NULL, status TEXT NOT NULL, evidence_json TEXT NOT NULL,
        updated_at TEXT NOT NULL, PRIMARY KEY(engagement_id,id));
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, engagement_id TEXT NOT NULL REFERENCES engagements(id),
        kind TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY, engagement_id TEXT NOT NULL REFERENCES engagements(id),
        tool TEXT NOT NULL, arguments_json TEXT NOT NULL, dedup TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS checkpoints (
        engagement_id TEXT PRIMARY KEY REFERENCES engagements(id), phase TEXT NOT NULL,
        next_step TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hosts (
        engagement_id TEXT NOT NULL REFERENCES engagements(id), id TEXT NOT NULL,
        address TEXT NOT NULL, hostname TEXT, os TEXT, role TEXT, domain TEXT,
        status TEXT, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(engagement_id, id));
      CREATE TABLE IF NOT EXISTS credentials (
        engagement_id TEXT NOT NULL REFERENCES engagements(id), id TEXT NOT NULL,
        username TEXT NOT NULL, domain TEXT, secret_type TEXT NOT NULL,
        secret_value TEXT NOT NULL, source TEXT, host_ref TEXT, notes TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(engagement_id, id));
      CREATE TABLE IF NOT EXISTS tunnels (
        engagement_id TEXT NOT NULL REFERENCES engagements(id), id TEXT NOT NULL,
        tool TEXT NOT NULL, local_endpoint TEXT, remote_endpoint TEXT, pivot_host TEXT,
        status TEXT, notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(engagement_id, id));
    ''')


def connect(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    migrate(conn)
    return conn


def get_engagement(conn, eid):
    row = conn.execute('SELECT * FROM engagements WHERE id=?', (eid,)).fetchone()
    if row is None:
        raise ValueError(f'unknown engagement: {eid}')
    return dict(row)


def event(conn, eid, kind, payload):
    safe = redact_secrets(payload)
    conn.execute('INSERT INTO events(engagement_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
                 (eid, kind, json.dumps(safe, ensure_ascii=False), now()))


def row_dict(row):
    return dict(row) if row is not None else None


def list_rows(conn, table, eid):
    return [dict(r) for r in conn.execute(
        f'SELECT * FROM {table} WHERE engagement_id=? ORDER BY id', (eid,))]


def require_row(conn, table, eid, item_id):
    row = conn.execute(
        f'SELECT * FROM {table} WHERE engagement_id=? AND id=?', (eid, item_id)).fetchone()
    if row is None:
        raise ValueError(f'unknown {table[:-1]}: {item_id}')
    return dict(row)


def upsert_host(conn, eid, args, creating):
    valid_id(args.id)
    stamp = now()
    if creating:
        if not args.address or not str(args.address).strip():
            raise ValueError('host address is required')
        conn.execute(
            '''INSERT INTO hosts(engagement_id,id,address,hostname,os,role,domain,status,notes,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
            (eid, args.id, args.address.strip(), args.hostname, args.os, args.role,
             args.domain, args.status, args.notes, stamp, stamp))
        event(conn, eid, 'host', {'id': args.id, 'action': 'add', 'address': args.address.strip()})
    else:
        current = require_row(conn, 'hosts', eid, args.id)
        fields = {
            'address': args.address if args.address is not None else current['address'],
            'hostname': args.hostname if args.hostname is not None else current['hostname'],
            'os': args.os if args.os is not None else current['os'],
            'role': args.role if args.role is not None else current['role'],
            'domain': args.domain if args.domain is not None else current['domain'],
            'status': args.status if args.status is not None else current['status'],
            'notes': args.notes if args.notes is not None else current['notes'],
        }
        if not str(fields['address']).strip():
            raise ValueError('host address cannot be empty')
        conn.execute(
            '''UPDATE hosts SET address=?, hostname=?, os=?, role=?, domain=?, status=?, notes=?, updated_at=?
               WHERE engagement_id=? AND id=?''',
            (fields['address'], fields['hostname'], fields['os'], fields['role'],
             fields['domain'], fields['status'], fields['notes'], stamp, eid, args.id))
        event(conn, eid, 'host', {'id': args.id, 'action': 'update'})
    return require_row(conn, 'hosts', eid, args.id)


def upsert_credential(conn, eid, args, creating):
    valid_id(args.id)
    stamp = now()
    if creating:
        if args.secret_type not in SECRET_TYPES:
            raise ValueError('unsupported secret_type')
        if not args.username or not str(args.username).strip():
            raise ValueError('username is required')
        if args.secret_value is None or args.secret_value == '':
            raise ValueError('secret_value is required')
        conn.execute(
            '''INSERT INTO credentials(engagement_id,id,username,domain,secret_type,secret_value,source,host_ref,notes,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
            (eid, args.id, args.username.strip(), args.domain, args.secret_type, args.secret_value,
             args.source, args.host_ref, args.notes, stamp, stamp))
        event(conn, eid, 'credential', {
            'id': args.id, 'action': 'add', 'username': args.username.strip(),
            'secret_type': args.secret_type, 'secret_value': args.secret_value})
    else:
        current = require_row(conn, 'credentials', eid, args.id)
        secret_type = args.secret_type if args.secret_type is not None else current['secret_type']
        if secret_type not in SECRET_TYPES:
            raise ValueError('unsupported secret_type')
        fields = {
            'username': args.username if args.username is not None else current['username'],
            'domain': args.domain if args.domain is not None else current['domain'],
            'secret_type': secret_type,
            'secret_value': args.secret_value if args.secret_value is not None else current['secret_value'],
            'source': args.source if args.source is not None else current['source'],
            'host_ref': args.host_ref if args.host_ref is not None else current['host_ref'],
            'notes': args.notes if args.notes is not None else current['notes'],
        }
        conn.execute(
            '''UPDATE credentials SET username=?, domain=?, secret_type=?, secret_value=?, source=?, host_ref=?, notes=?, updated_at=?
               WHERE engagement_id=? AND id=?''',
            (fields['username'], fields['domain'], fields['secret_type'], fields['secret_value'],
             fields['source'], fields['host_ref'], fields['notes'], stamp, eid, args.id))
        event(conn, eid, 'credential', {
            'id': args.id, 'action': 'update', 'secret_value': fields['secret_value']})
    stored = require_row(conn, 'credentials', eid, args.id)
    return stored


def upsert_tunnel(conn, eid, args, creating):
    valid_id(args.id)
    stamp = now()
    if creating:
        if args.tool not in TUNNEL_TOOLS:
            raise ValueError('unsupported tunnel tool')
        conn.execute(
            '''INSERT INTO tunnels(engagement_id,id,tool,local_endpoint,remote_endpoint,pivot_host,status,notes,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?)''',
            (eid, args.id, args.tool, args.local_endpoint, args.remote_endpoint,
             args.pivot_host, args.status, args.notes, stamp, stamp))
        event(conn, eid, 'tunnel', {'id': args.id, 'action': 'add', 'tool': args.tool})
    else:
        current = require_row(conn, 'tunnels', eid, args.id)
        tool = args.tool if args.tool is not None else current['tool']
        if tool not in TUNNEL_TOOLS:
            raise ValueError('unsupported tunnel tool')
        fields = {
            'tool': tool,
            'local_endpoint': args.local_endpoint if args.local_endpoint is not None else current['local_endpoint'],
            'remote_endpoint': args.remote_endpoint if args.remote_endpoint is not None else current['remote_endpoint'],
            'pivot_host': args.pivot_host if args.pivot_host is not None else current['pivot_host'],
            'status': args.status if args.status is not None else current['status'],
            'notes': args.notes if args.notes is not None else current['notes'],
        }
        conn.execute(
            '''UPDATE tunnels SET tool=?, local_endpoint=?, remote_endpoint=?, pivot_host=?, status=?, notes=?, updated_at=?
               WHERE engagement_id=? AND id=?''',
            (fields['tool'], fields['local_endpoint'], fields['remote_endpoint'],
             fields['pivot_host'], fields['status'], fields['notes'], stamp, eid, args.id))
        event(conn, eid, 'tunnel', {'id': args.id, 'action': 'update'})
    return require_row(conn, 'tunnels', eid, args.id)


def md_cell(value):
    text = '' if value is None else str(value)
    return text.replace('|', '\\|').replace('\n', ' ')


def md_table(headers, rows):
    lines = ['| ' + ' | '.join(headers) + ' |',
             '| ' + ' | '.join('---' for _ in headers) + ' |']
    if not rows:
        lines.append('| ' + ' | '.join('—' for _ in headers) + ' |')
        return '\n'.join(lines)
    for row in rows:
        lines.append('| ' + ' | '.join(md_cell(col) for col in row) + ' |')
    return '\n'.join(lines)


def export_markdown(conn, engagement):
    eid = engagement['id']
    scope = json.loads(engagement['scope_json'])
    hosts = list_rows(conn, 'hosts', eid)
    findings = [dict(r) for r in conn.execute(
        'SELECT * FROM findings WHERE engagement_id=? ORDER BY id', (eid,))]
    tunnels = list_rows(conn, 'tunnels', eid)
    credentials = list_rows(conn, 'credentials', eid)
    checkpoint = conn.execute('SELECT * FROM checkpoints WHERE engagement_id=?', (eid,)).fetchone()
    active = [t for t in tunnels if (t.get('status') or '').lower() in ACTIVE_TUNNEL_STATUSES]
    historical = [t for t in tunnels if t not in active]
    lines = [
        f'# Engagement report: {eid}',
        '',
        'Draft generated from local engagement state. Credential secrets are redacted.',
        '',
        '## Scope and metadata',
        '',
        f'- Engagement ID: `{eid}`',
        f'- Graph group: `{engagement["group_id"]}`',
        f'- Created: {engagement["created_at"]}',
        f'- Scope: {", ".join(scope) if scope else "—"}',
    ]
    if checkpoint:
        lines.extend([
            f'- Phase: {checkpoint["phase"]}',
            f'- Next step: {checkpoint["next_step"]}',
        ])
    lines.extend(['', '## Hosts', '', md_table(
        ['ID', 'Address', 'Hostname', 'OS', 'Role', 'Domain', 'Status', 'Notes'],
        [[h['id'], h['address'], h['hostname'], h['os'], h['role'], h['domain'], h['status'], h['notes']]
         for h in hosts]),
        '', '## Findings and evidence', ''])
    if not findings:
        lines.append('No findings recorded.')
    else:
        for finding in findings:
            evidence = json.loads(finding['evidence_json'] or '[]')
            lines.extend([
                f'### {finding["id"]}',
                '',
                f'- Status: {finding["status"]}',
                f'- Hypothesis: {finding["hypothesis"]}',
                f'- Updated: {finding["updated_at"]}',
                '- Evidence:',
            ])
            if evidence:
                lines.extend(f'  - `{item}`' for item in evidence)
            else:
                lines.append('  - none')
            lines.append('')
    lines.extend(['## Tunnels', '', '### Active', '', md_table(
        ['ID', 'Tool', 'Local', 'Remote', 'Pivot', 'Status', 'Notes'],
        [[t['id'], t['tool'], t['local_endpoint'], t['remote_endpoint'], t['pivot_host'], t['status'], t['notes']]
         for t in active]),
        '', '### Historical', '', md_table(
        ['ID', 'Tool', 'Local', 'Remote', 'Pivot', 'Status', 'Notes'],
        [[t['id'], t['tool'], t['local_endpoint'], t['remote_endpoint'], t['pivot_host'], t['status'], t['notes']]
         for t in historical]),
        '', '## Credentials (redacted)', '', md_table(
        ['ID', 'Username', 'Domain', 'Type', 'Source', 'Host', 'Secret', 'Notes'],
        [[c['id'], c['username'], c['domain'], c['secret_type'], c['source'], c['host_ref'],
          REDACTED, c['notes']] for c in credentials]),
        ''])
    return '\n'.join(lines).rstrip() + '\n'


def check_outbox_privacy(conn, payload):
    _privacy.check_privacy(payload)
    # Check decoded strings, including keys and text with JSON escape characters.
    def strings(value):
        if isinstance(value, str):
            yield value
        elif isinstance(value, dict):
            for key, item in value.items():
                yield key
                yield from strings(item)
        elif isinstance(value, list):
            for item in value:
                yield from strings(item)

    fields = tuple(strings(payload))
    for (secret,) in conn.execute("SELECT secret_value FROM credentials WHERE secret_value <> ''"):
        if any(secret in field for field in fields):
            raise ValueError('Refusing to disclose a stored credential in outbox data')


def queue_payload(conn, engagement, tool, arguments_file):
    payload = json.loads(Path(arguments_file).read_text(), object_pairs_hook=_privacy.unique_object)
    payload = redact_secrets(payload)
    if not isinstance(payload, dict):
        raise ValueError('MCP arguments must be a JSON object')
    if payload.get('group_id', engagement['group_id']) != engagement['group_id']:
        raise ValueError('outbox group does not match engagement')
    payload['group_id'] = engagement['group_id']
    check_outbox_privacy(conn, payload)
    encoded = json.dumps(payload, sort_keys=True, ensure_ascii=False)
    if contains_raw_secret(payload):
        raise ValueError('refusing to queue unredacted secrets')
    dedup = hashlib.sha256(f'{engagement["id"]}:{tool}:{encoded}'.encode()).hexdigest()
    conn.execute('INSERT OR IGNORE INTO outbox(engagement_id,tool,arguments_json,dedup,created_at) VALUES(?,?,?,?,?)',
                 (engagement['id'], tool, encoded, dedup, now()))
    return {'queued': True, 'dedup': dedup}


def pending_outbox(conn, eid):
    rows = []
    for row in conn.execute(
            "SELECT * FROM outbox WHERE engagement_id=? AND status='pending' ORDER BY id", (eid,)):
        item = dict(row)
        payload = redact_secrets(json.loads(item['arguments_json']))
        check_outbox_privacy(conn, payload)
        item['arguments_json'] = json.dumps(payload, sort_keys=True, ensure_ascii=False)
        rows.append(item)
    return rows


def run(args):
    with connect(args.db) as conn:
        if args.command == 'init':
            eid = valid_id(args.id or ('eng-' + uuid4().hex[:16]))
            group = valid_id(args.group or eid)
            if any(not s.strip() for s in args.scope):
                raise ValueError('scope cannot be empty')
            conn.execute('INSERT INTO engagements VALUES(?,?,?,?)',
                         (eid, group, json.dumps(args.scope), now()))
            event(conn, eid, 'created', {'scope': args.scope, 'group_id': group})
            return get_engagement(conn, eid)
        engagement = get_engagement(conn, args.engagement)
        eid = engagement['id']
        if args.command in ('status', 'budget', 'budget-recover', 'budget-settle'):
            ledger = budget_ledger(args.db)
        if args.command == 'budget':
            return ledger.authorize(eid, args.limit_usd, args.authorization, args.unit)
        if args.command == 'budget-recover':
            return ledger.recover(eid, args.run, args.termination_evidence)
        if args.command == 'budget-settle':
            return ledger.settle(eid, args.run, args.cost_usd, args.evidence)
        if args.command == 'status':
            checkpoint = conn.execute('SELECT * FROM checkpoints WHERE engagement_id=?', (eid,)).fetchone()
            credentials = []
            for row in list_rows(conn, 'credentials', eid):
                item = dict(row)
                item['secret_value'] = REDACTED
                credentials.append(item)
            return {'engagement': engagement, 'strix_budget': ledger.status(eid),
                    'checkpoint': dict(checkpoint) if checkpoint else None,
                    'findings': [dict(r) for r in conn.execute('SELECT * FROM findings WHERE engagement_id=? ORDER BY id', (eid,))],
                    'hosts': list_rows(conn, 'hosts', eid),
                    'credentials': credentials,
                    'tunnels': list_rows(conn, 'tunnels', eid),
                    'pending_sync': conn.execute("SELECT count(*) FROM outbox WHERE engagement_id=? AND status='pending'", (eid,)).fetchone()[0]}
        if args.command == 'checkpoint':
            conn.execute('''INSERT INTO checkpoints VALUES(?,?,?,?)
              ON CONFLICT(engagement_id) DO UPDATE SET phase=excluded.phase,
              next_step=excluded.next_step,updated_at=excluded.updated_at''',
              (eid, args.phase, args.next_step, now()))
            event(conn, eid, 'checkpoint', {'phase': args.phase, 'next_step': args.next_step})
            return {'engagement_id': eid, 'phase': args.phase, 'next_step': args.next_step}
        if args.command == 'record':
            valid_id(args.finding)
            evidence = args.evidence or []
            if args.status in ('reproduced', 'confirmed') and not evidence:
                raise ValueError('reproduced/confirmed requires at least one evidence reference')
            conn.execute('''INSERT INTO findings VALUES(?,?,?,?,?,?)
                ON CONFLICT(engagement_id,id) DO UPDATE SET hypothesis=excluded.hypothesis,
                status=excluded.status,evidence_json=excluded.evidence_json,updated_at=excluded.updated_at''',
                (eid, args.finding, args.hypothesis, args.status, json.dumps(evidence), now()))
            event(conn, eid, 'finding', {'id': args.finding, 'status': args.status, 'evidence': evidence})
            return {'engagement_id': eid, 'finding': args.finding, 'status': args.status}
        if args.command == 'queue':
            return queue_payload(conn, engagement, args.tool, args.arguments_file)
        if args.command == 'outbox':
            return pending_outbox(conn, eid)
        if args.command == 'ack':
            cur = conn.execute("UPDATE outbox SET status='sent' WHERE engagement_id=? AND id=? AND status='pending'", (eid, args.item))
            if cur.rowcount != 1:
                raise ValueError('pending outbox item not found in this engagement')
            event(conn, eid, 'synced', {'outbox_id': args.item})
            return {'sent': args.item}
        if args.command == 'host':
            if args.host_command == 'list':
                return list_rows(conn, 'hosts', eid)
            return upsert_host(conn, eid, args, creating=args.host_command == 'add')
        if args.command == 'credential':
            if args.credential_command == 'list':
                rows = []
                for row in list_rows(conn, 'credentials', eid):
                    item = dict(row)
                    if not args.reveal:
                        item['secret_value'] = REDACTED
                    rows.append(item)
                return rows
            stored = upsert_credential(conn, eid, args, creating=args.credential_command == 'add')
            public = dict(stored)
            public['secret_value'] = REDACTED
            return public
        if args.command == 'tunnel':
            if args.tunnel_command == 'list':
                return list_rows(conn, 'tunnels', eid)
            return upsert_tunnel(conn, eid, args, creating=args.tunnel_command == 'add')
        if args.command == 'export':
            if args.format != 'md':
                raise ValueError('only --format md is supported')
            markdown = export_markdown(conn, engagement)
            if args.output:
                Path(args.output).write_text(markdown)
                return {'exported': str(Path(args.output)), 'format': 'md'}
            return markdown
        raise ValueError(f'unsupported command: {args.command}')


def add_host_fields(parser, required=False):
    parser.add_argument('--id', required=True)
    parser.add_argument('--address', required=required)
    parser.add_argument('--hostname')
    parser.add_argument('--os')
    parser.add_argument('--role')
    parser.add_argument('--domain')
    parser.add_argument('--status')
    parser.add_argument('--notes')


def add_credential_fields(parser, required=False):
    parser.add_argument('--id', required=True)
    parser.add_argument('--username', required=required)
    parser.add_argument('--domain')
    parser.add_argument('--secret-type', choices=SECRET_TYPES, required=required)
    parser.add_argument('--secret-stdin', action='store_true', required=required,
                        help='Read the secret from redirected standard input')
    parser.add_argument('--source')
    parser.add_argument('--host-ref')
    parser.add_argument('--notes')


def add_tunnel_fields(parser, required=False):
    parser.add_argument('--id', required=True)
    parser.add_argument('--tool', choices=TUNNEL_TOOLS, required=required)
    parser.add_argument('--local-endpoint')
    parser.add_argument('--remote-endpoint')
    parser.add_argument('--pivot-host')
    parser.add_argument('--status')
    parser.add_argument('--notes')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--db', default=str(DEFAULT_DB))
    sub = p.add_subparsers(dest='command', required=True)
    init = sub.add_parser('init')
    init.add_argument('--id')
    init.add_argument('--group')
    init.add_argument('--scope', action='append', required=True)
    for name in ('status', 'checkpoint', 'record', 'queue', 'outbox', 'ack', 'budget', 'budget-settle', 'budget-recover', 'export'):
        s = sub.add_parser(name)
        s.add_argument('--engagement', required=True)
        if name == 'budget':
            s.add_argument('--limit-usd', required=True)
            s.add_argument('--authorization', required=True)
            s.add_argument('--unit', choices=('engagement', 'task'), default='engagement')
        if name == 'budget-recover':
            s.add_argument('--run', required=True)
            s.add_argument('--termination-evidence', required=True)
        if name == 'budget-settle':
            s.add_argument('--run', required=True)
            s.add_argument('--cost-usd', required=True)
            s.add_argument('--evidence', required=True)
        if name == 'checkpoint':
            s.add_argument('--phase', choices=('recon', 'validation', 'reporting', 'complete', 'paused'), required=True)
            s.add_argument('--next-step', required=True)
        if name == 'record':
            s.add_argument('--finding', required=True)
            s.add_argument('--hypothesis', required=True)
            s.add_argument('--status', choices=STATUSES, required=True)
            s.add_argument('--evidence', action='append')
        if name == 'queue':
            s.add_argument('--tool', choices=('add_memory', 'add_triplet'), required=True)
            s.add_argument('--arguments-file', required=True)
        if name == 'ack':
            s.add_argument('--item', type=int, required=True)
        if name == 'export':
            s.add_argument('--format', choices=('md',), required=True)
            s.add_argument('--output')
    host = sub.add_parser('host')
    host.add_argument('--engagement', required=True)
    host_sub = host.add_subparsers(dest='host_command', required=True)
    add_host_fields(host_sub.add_parser('add'), required=True)
    host_sub.add_parser('list')
    add_host_fields(host_sub.add_parser('update'))
    credential = sub.add_parser('credential')
    credential.add_argument('--engagement', required=True)
    cred_sub = credential.add_subparsers(dest='credential_command', required=True)
    add_credential_fields(cred_sub.add_parser('add'), required=True)
    cred_list = cred_sub.add_parser('list')
    cred_list.add_argument('--reveal', action='store_true',
                           help='Show local secret values. Graphiti sync and export always redact.')
    add_credential_fields(cred_sub.add_parser('update'))
    tunnel = sub.add_parser('tunnel')
    tunnel.add_argument('--engagement', required=True)
    tun_sub = tunnel.add_subparsers(dest='tunnel_command', required=True)
    add_tunnel_fields(tun_sub.add_parser('add'), required=True)
    tun_sub.add_parser('list')
    add_tunnel_fields(tun_sub.add_parser('update'))
    try:
        if any(arg.split('=', 1)[0] == '--secret-value' for arg in sys.argv[1:]):
            raise ValueError('Do not pass secrets as arguments. Use --secret-stdin.')
        args = p.parse_args()
        if hasattr(args, 'secret_stdin'):
            args.secret_value = None
            if args.secret_stdin:
                if sys.stdin.isatty():
                    raise ValueError('Redirect standard input to avoid terminal echo')
                args.secret_value = sys.stdin.read().removesuffix('\n')
                if not args.secret_value:
                    raise ValueError('Empty secret')
        result = run(args)
        if isinstance(result, str):
            print(result, end='')
        else:
            print(json.dumps(result, ensure_ascii=False, indent=2))
    except (ValueError, sqlite3.Error, OSError, ImportError) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)


if __name__ == '__main__':
    main()
