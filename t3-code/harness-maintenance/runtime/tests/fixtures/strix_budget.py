"""Test double for HexStrike budget accounting used by offline harness tests."""
import json
from pathlib import Path


def identifier(value):
    return value


class BudgetLedger:
    def __init__(self, root):
        self.path = Path(root) / 'strix-budget-fixture.json'
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def _load(self):
        if not self.path.exists():
            return {}
        return json.loads(self.path.read_text())

    def _save(self, data):
        self.path.write_text(json.dumps(data))

    def authorize(self, engagement_id, limit_usd, authorization, unit='engagement'):
        data = self._load()
        data[engagement_id] = str(limit_usd)
        self._save(data)
        return {'engagement_id': engagement_id, 'limit_usd': str(limit_usd),
                'authorization': authorization, 'unit': unit}

    def recover(self, engagement_id, run, termination_evidence):
        return {'engagement_id': engagement_id, 'run': run,
                'termination_evidence': termination_evidence}

    def settle(self, engagement_id, run, cost_usd, evidence):
        return {'engagement_id': engagement_id, 'run': run,
                'cost_usd': str(cost_usd), 'evidence': evidence}

    def status(self, engagement_id):
        remaining = self._load().get(engagement_id, '0')
        return {'summary': {'remaining_usd': remaining, 'limit_usd': remaining}}
