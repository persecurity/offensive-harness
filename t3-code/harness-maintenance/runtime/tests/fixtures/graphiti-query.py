"""Minimal Graphiti query helper used when the HexStrike copy is absent."""
import json
import re


SAFE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$')


def queries(kind, group, term, limit, offset):
    if not SAFE.fullmatch(group):
        raise ValueError('invalid group identifier')
    if not isinstance(limit, int) or limit < 1 or limit > 200:
        raise ValueError('limit must be between 1 and 200')
    if kind == 'search':
        if not term:
            raise ValueError('search term required')
        encoded = json.dumps(term.lower(), ensure_ascii=False)
        clause = f'CONTAINS {encoded} ORDER BY n.uuid SKIP {offset} LIMIT {limit}'
        return [('nodes', clause), ('facts', clause)]
    if kind == 'host':
        clause = f'MATCH (n) RETURN n ORDER BY n.uuid SKIP {offset} LIMIT {limit}'
        return [('hosts', clause)]
    raise ValueError('unsupported query kind')
