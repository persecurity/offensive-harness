#!/usr/bin/env python3
"""Validate a local memory envelope without connecting to Graphiti."""
import argparse
import json
from pathlib import Path
import re

SENSITIVE_KEYS = {'password', 'passwd', 'cookie', 'cookies', 'authorization',
                  'api_key', 'access_token', 'refresh_token', 'client_secret', 'private_key'}
SECRET = re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|'
                    r'\bBearer\s+(?!\[REDACTED\])\S+|'
                    r'\bsk-(?:or-|proj-)?[A-Za-z0-9_-]{16,}|'
                    r'\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+')


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate JSON key')
        result[key] = value
    return result


def check_privacy(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key.lower().replace('-', '_') in SENSITIVE_KEYS and item not in (None, '', '[REDACTED]'):
                raise ValueError('Sensitive credential field; redact before storage')
            check_privacy(item)
    elif isinstance(value, list):
        for item in value:
            check_privacy(item)
    elif isinstance(value, str) and SECRET.search(value):
        raise ValueError('Possible credential in text; redact before storage')


def validate(envelope, group):
    if not isinstance(envelope, dict):
        raise ValueError('Expected a memory envelope')
    if envelope.get('tool') not in {'add_memory', 'add_triplet'}:
        raise ValueError('Unsupported memory operation')
    arguments = envelope.get('arguments')
    if not isinstance(arguments, dict) or arguments.get('group_id') != group:
        raise ValueError('Memory group does not match the selected group')
    sources = envelope.get('evidence_refs')
    if not isinstance(sources, list) or not sources or any(not isinstance(s, str) or not s.strip() for s in sources):
        raise ValueError('Supply at least one evidence reference')
    if envelope.get('status') not in {'hypothesis', 'observed', 'reproduced', 'confirmed', 'rejected'}:
        raise ValueError('Supply an explicit evidence status')
    required = ('name', 'episode_body') if envelope['tool'] == 'add_memory' else ('fact',)
    for key in required:
        if not isinstance(arguments.get(key), str) or not arguments[key].strip():
            raise ValueError('Required memory text is missing')
    check_privacy(envelope)
    return {'valid': True, 'group_id': group, 'tool': envelope['tool'],
            'evidence_refs': sources, 'status': envelope['status'],
            'limitations': 'Syntax and privacy heuristics only; no factual verification or MCP schema validation'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file', type=Path)
    parser.add_argument('--group', required=True)
    args = parser.parse_args()
    try:
        envelope = json.loads(args.file.read_text(), object_pairs_hook=unique_object,
                              parse_constant=lambda _: (_ for _ in ()).throw(ValueError('Non-finite JSON number')))
        print(json.dumps(validate(envelope, args.group), ensure_ascii=False))
    except (ValueError, OSError):
        # Never echo supplied values or JSON fragments in diagnostics.
        parser.exit(2, 'Memory validation failed. Check JSON, group, sources, status and redaction.\n')


if __name__ == '__main__':
    main()
