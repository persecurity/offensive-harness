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
from strix_budget import BudgetLedger

DEFAULT_DB = Path(__file__).resolve().parents[1] / '.run' / 'engagements.sqlite'
_privacy_spec = importlib.util.spec_from_file_location('memory_privacy', Path(__file__).with_name('validate-memory.py'))
_privacy = importlib.util.module_from_spec(_privacy_spec)
_privacy_spec.loader.exec_module(_privacy)

STATUSES = ('hypothesis', 'observed', 'reproduced', 'confirmed', 'rejected')


def now():
    return datetime.now(timezone.utc).isoformat()


def valid_id(value):
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}', value):
        raise ValueError('id/group must be 1–100 letters, digits, underscores or hyphens')
    return value


def connect(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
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
    ''')
    return conn


def get_engagement(conn, eid):
    row = conn.execute('SELECT * FROM engagements WHERE id=?', (eid,)).fetchone()
    if row is None:
        raise ValueError(f'unknown engagement: {eid}')
    return dict(row)


def event(conn, eid, kind, payload):
    conn.execute('INSERT INTO events(engagement_id,kind,payload_json,created_at) VALUES(?,?,?,?)',
                 (eid, kind, json.dumps(payload, ensure_ascii=False), now()))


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
        ledger = BudgetLedger(os.environ.get('STRIX_BUDGET_ROOT') or Path(args.db).parent)
        if args.command == 'budget':
            return ledger.authorize(eid, args.limit_usd, args.authorization, args.unit)
        if args.command == 'budget-recover':
            return ledger.recover(eid, args.run, args.termination_evidence)
        if args.command == 'budget-settle':
            return ledger.settle(eid, args.run, args.cost_usd, args.evidence)
        if args.command == 'status':
            checkpoint=conn.execute('SELECT * FROM checkpoints WHERE engagement_id=?',(eid,)).fetchone()
            return {'engagement': engagement, 'strix_budget': ledger.status(eid),
                    'checkpoint':dict(checkpoint) if checkpoint else None,
                    'findings': [dict(r) for r in conn.execute('SELECT * FROM findings WHERE engagement_id=? ORDER BY id', (eid,))],
                    'pending_sync': conn.execute("SELECT count(*) FROM outbox WHERE engagement_id=? AND status='pending'", (eid,)).fetchone()[0]}
        if args.command == 'checkpoint':
            conn.execute('''INSERT INTO checkpoints VALUES(?,?,?,?)
              ON CONFLICT(engagement_id) DO UPDATE SET phase=excluded.phase,
              next_step=excluded.next_step,updated_at=excluded.updated_at''',
              (eid,args.phase,args.next_step,now()))
            event(conn,eid,'checkpoint',{'phase':args.phase,'next_step':args.next_step})
            return {'engagement_id':eid,'phase':args.phase,'next_step':args.next_step}
        if args.command == 'record':
            valid_id(args.finding)
            evidence = args.evidence or []
            if args.status in ('reproduced', 'confirmed') and not evidence:
                raise ValueError('reproduced/confirmed requires at least one evidence reference')
            conn.execute('''INSERT INTO findings VALUES(?,?,?,?,?,?)
                ON CONFLICT(engagement_id,id) DO UPDATE SET hypothesis=excluded.hypothesis,
                status=excluded.status,evidence_json=excluded.evidence_json,updated_at=excluded.updated_at''',
                (eid,args.finding,args.hypothesis,args.status,json.dumps(evidence),now()))
            event(conn,eid,'finding',{'id':args.finding,'status':args.status,'evidence':evidence})
            return {'engagement_id':eid,'finding':args.finding,'status':args.status}
        if args.command == 'queue':
            payload = json.loads(Path(args.arguments_file).read_text(), object_pairs_hook=_privacy.unique_object)
            _privacy.check_privacy(payload)
            if not isinstance(payload, dict):
                raise ValueError('MCP arguments must be a JSON object')
            if payload.get('group_id',engagement['group_id']) != engagement['group_id']:
                raise ValueError('outbox group does not match engagement')
            payload['group_id'] = engagement['group_id']
            encoded = json.dumps(payload,sort_keys=True,ensure_ascii=False)
            dedup = hashlib.sha256(f'{eid}:{args.tool}:{encoded}'.encode()).hexdigest()
            conn.execute('INSERT OR IGNORE INTO outbox(engagement_id,tool,arguments_json,dedup,created_at) VALUES(?,?,?,?,?)',
                         (eid,args.tool,encoded,dedup,now()))
            return {'queued':True,'dedup':dedup}
        if args.command == 'outbox':
            return [dict(r) for r in conn.execute("SELECT * FROM outbox WHERE engagement_id=? AND status='pending' ORDER BY id",(eid,))]
        if args.command == 'ack':
            cur=conn.execute("UPDATE outbox SET status='sent' WHERE engagement_id=? AND id=? AND status='pending'",(eid,args.item))
            if cur.rowcount != 1:
                raise ValueError('pending outbox item not found in this engagement')
            event(conn,eid,'synced',{'outbox_id':args.item})
            return {'sent':args.item}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--db',default=str(DEFAULT_DB))
    sub=p.add_subparsers(dest='command',required=True)
    init=sub.add_parser('init');init.add_argument('--id');init.add_argument('--group');init.add_argument('--scope',action='append',required=True)
    for name in ('status','checkpoint','record','queue','outbox','ack','budget','budget-settle','budget-recover'):
        s=sub.add_parser(name);s.add_argument('--engagement',required=True)
        if name=='budget':
            s.add_argument('--limit-usd',required=True)
            s.add_argument('--authorization',required=True)
            s.add_argument('--unit',choices=('engagement','task'),default='engagement')
        if name=='budget-recover':
            s.add_argument('--run',required=True)
            s.add_argument('--termination-evidence',required=True)
        if name=='budget-settle':
            s.add_argument('--run',required=True)
            s.add_argument('--cost-usd',required=True)
            s.add_argument('--evidence',required=True)
        if name=='checkpoint':
            s.add_argument('--phase',choices=('recon','validation','reporting','complete','paused'),required=True)
            s.add_argument('--next-step',required=True)
        if name=='record':
            s.add_argument('--finding',required=True);s.add_argument('--hypothesis',required=True)
            s.add_argument('--status',choices=STATUSES,required=True);s.add_argument('--evidence',action='append')
        if name=='queue':
            s.add_argument('--tool',choices=('add_memory','add_triplet'),required=True)
            s.add_argument('--arguments-file',required=True)
        if name=='ack':s.add_argument('--item',type=int,required=True)
    try:
        print(json.dumps(run(p.parse_args()),ensure_ascii=False,indent=2))
    except (ValueError,sqlite3.Error,OSError) as exc:
        print(str(exc),file=sys.stderr);sys.exit(2)


if __name__=='__main__':main()
