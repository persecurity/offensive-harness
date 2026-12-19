"""Offline tests for privacy validation, settings, and service configuration."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

BASE = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


memory = load('memory', BASE / 'runtime/scripts/validate-memory.py')
maintain = load('maintain', BASE / 'maintain.py')


class MemoryTests(unittest.TestCase):
    def envelope(self):
        return {'tool': 'add_memory', 'arguments': {'group_id': 'lab-a', 'name': 'observation',
                'episode_body': 'The local fixture returned an expected response.'},
                'evidence_refs': ['evidence/fixture.json'], 'status': 'observed'}

    def test_sanitized_fact_has_source_and_explicit_status(self):
        self.assertTrue(memory.validate(self.envelope(), 'lab-a')['valid'])

    def test_group_mix_and_missing_sources_fail(self):
        for field, value in [('evidence_refs', []), ('status', 'verified-by-model')]:
            envelope = self.envelope()
            envelope[field] = value
            with self.assertRaises(ValueError):
                memory.validate(envelope, 'lab-a')
        with self.assertRaises(ValueError):
            memory.validate(self.envelope(), 'lab-b')

    def test_nested_credentials_and_text_tokens_fail(self):
        for credential in [{'nested': {'authorization': 'secret'}},
                           {'text': 'Bearer private-value'},
                           {'text': 'sk-or-' + 'x' * 24}]:
            with self.assertRaises(ValueError):
                memory.check_privacy(credential)
        memory.check_privacy({'authorization': '[REDACTED]'})

    def test_duplicate_keys_fail(self):
        with self.assertRaises(ValueError):
            json.loads('{"group_id":"a","group_id":"b"}', object_pairs_hook=memory.unique_object)


class ConfigTests(unittest.TestCase):
    def test_settings_never_return_secret_values(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.env').write_text('LLM_API_KEY=private-value\nSTRIX_LLM=fixture/model\n')
            values = maintain.settings(root)
            self.assertNotIn('private-value', json.dumps(values))
            self.assertEqual(values['STRIX_LLM'], 'fixture/model')
            self.assertEqual(values['GRAPHITI_MODEL'], 'z-ai/glm-5.3-flash')

    def test_graphiti_and_strix_defaults_use_glm_flash(self):
        example = (BASE / 'runtime' / '.env.example').read_text()
        self.assertIn('STRIX_LLM=openrouter/z-ai/glm-5.3-flash', example)
        self.assertIn('GRAPHITI_MODEL=z-ai/glm-5.3-flash', example)
        self.assertNotIn('\nSTRIX_LLM=openrouter/z-ai/glm-5.3\n', example)
        self.assertNotIn('\nGRAPHITI_MODEL=z-ai/glm-5.3\n', example)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.env').write_text('STRIX_LLM=openrouter/z-ai/glm-5.3-flash\n')
            values = maintain.settings(root)
            self.assertEqual(values['GRAPHITI_MODEL'], 'z-ai/glm-5.3-flash')
            self.assertEqual(values['STRIX_LLM'], 'openrouter/z-ai/glm-5.3-flash')

    def test_units_quote_spaces_and_percent_specifiers(self):
        text = maintain.unit_text('graphiti', Path('/tmp/path with spaces/100%'))
        self.assertIn('ExecStart="/tmp/path with spaces/100%%/start-graphiti.sh"', text)
        self.assertIn('KillMode=control-group', text)


if __name__ == '__main__':
    unittest.main()
