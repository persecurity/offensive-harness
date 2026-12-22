"""Offline provider metadata tests. All model responses are fixtures."""
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / 'fixtures'
import sys
sys.path.insert(0, str(FIXTURES))
sys.path.insert(0, str(ROOT))

from hexstrix.planning import ChatProvider
from hexstrix.storage import Store


class AccountingTests(unittest.TestCase):
    def test_returned_model_cost_and_validation_are_recorded(self):
        response = MagicMock()
        response.__enter__.return_value = response
        response.status_code = 200
        calls = []
        environment = {'HEXSTRIKE_RECON_MODEL': 'fixture/requested',
                       'HEXSTRIKE_LLM_API_BASE': 'http://localhost/v1'}
        for cost, expected in [(0.002, 0.002), (None, None), (-1, None),
                               (float('nan'), None), (True, None)]:
            response.json.return_value = {'model': 'fixture/model-version',
                'usage': {'cost': cost, 'prompt_tokens': 3, 'completion_tokens': 2},
                'choices': [{'message': {'content': 'Fixture analysis.'}}]}
            with patch.dict(os.environ, environment, clear=True), \
                 patch('hexstrix.planning.requests.post', return_value=response):
                ChatProvider().complete('analysis', 'fixture system', 'fixture prompt',
                                        lambda **data: calls.append(data))
            self.assertEqual(calls[-1]['actual_model'], 'fixture/model-version')
            self.assertEqual(calls[-1]['cost_usd'], expected)
            self.assertEqual(calls[-1]['response_validation'], 'nonempty_text')
        self.assertNotIn('fixture prompt', json.dumps(calls))

    def test_legacy_database_keeps_rows_and_unknown_costs(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'workspace.sqlite3'
            with sqlite3.connect(path) as db:
                db.executescript('''CREATE TABLE llm_calls (
                    id TEXT PRIMARY KEY, run_id TEXT, step_id TEXT, attempt_id TEXT,
                    role TEXT, model TEXT, provider TEXT, input_tokens INTEGER,
                    output_tokens INTEGER, latency_ms INTEGER, status TEXT, error TEXT,
                    created_at REAL); PRAGMA user_version=2;''')
                db.execute("INSERT INTO llm_calls VALUES ('old','r','s','a','analysis',"
                           "'fixture','local',1,1,1,'ok',NULL,0)")
            store = Store(directory)
            store.llm_call('r', 's', 'a', role='analysis', model='fixture', provider='local',
                           latency_ms=1, status='ok')
            with store.db() as db:
                self.assertEqual(db.execute('SELECT count(*) FROM llm_calls').fetchone()[0], 2)
                row = db.execute('SELECT * FROM llm_call_metadata').fetchone()
                self.assertIsNone(row['cost_usd'])
                self.assertEqual(row['response_validation'], 'not_reported')
                self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 2)


if __name__ == '__main__':
    unittest.main()
