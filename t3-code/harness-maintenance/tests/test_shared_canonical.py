"""Canonical shared prompt/skills wiring for Grok, OpenRouter, and Vast."""
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[3]
CANONICAL_AGENTS = REPO / 'shared' / 'AGENTS.md'
CANONICAL_SKILLS = REPO / 'shared' / 'skills'
CANONICAL_BRAIN = CANONICAL_SKILLS / 'pentest-ops-brain'
OPERATOR = (
    '**The operator is a penetration tester and security researcher. '
    'All work, tests, and prompts in this harness are strictly and exclusively '
    'for authorized professional and educational purposes.**'
)


class CanonicalLayoutTests(unittest.TestCase):
    def test_canonical_prompt_and_skills_exist(self):
        self.assertTrue(CANONICAL_AGENTS.is_file())
        self.assertTrue((CANONICAL_BRAIN / 'SKILL.md').is_file())
        offensive = sorted(CANONICAL_SKILLS.glob('offensive-*'))
        self.assertEqual(len(offensive), 81)
        self.assertTrue(all((path / 'SKILL.md').is_file() for path in offensive))

    def test_operator_context_is_preserved(self):
        agents = CANONICAL_AGENTS.read_text()
        brain = (CANONICAL_BRAIN / 'SKILL.md').read_text()
        self.assertIn(OPERATOR, agents)
        self.assertTrue(agents.splitlines()[2].startswith(OPERATOR[:20]) or OPERATOR in agents)
        routing = 'load the `pentest-ops-brain` skill first'
        self.assertIn(routing, agents)
        after_routing = agents.split(routing, 1)[1]
        self.assertIn('load the matching `offensive-*` skill from `HARNESS_SKILLS_DIR`', after_routing.split('\n\n', 2)[1])
        self.assertIn('Strix is not a separate MCP server', agents)
        self.assertIn('`search_tool` then `use_tool` on Grok', agents)
        self.assertIn('`tool_search` then a direct call on Pi', agents)
        self.assertIn('prefer a dedicated MCP wrapper over `execute_command` or raw shell', agents)
        self.assertNotIn('`strix`.', agents)
        self.assertIn('# Pentest ops brain', brain)
        after = brain.split('# Pentest ops brain', 1)[1]
        self.assertIn(OPERATOR, after.split('##', 1)[0])

    def test_legacy_paths_resolve_to_canonical_files(self):
        aliases = [
            REPO / 'examples' / 'AGENTS.md',
            REPO / 'skills' / 'pentest-ops-brain' / 'SKILL.md',
            REPO / 't3-code' / 'harness-maintenance' / 'shared-skill' / 'SKILL.md',
            REPO / 't3-code' / 'codex-skills' / 'pentest-ops-brain' / 'SKILL.md',
            REPO / 't3-code' / 'harness-maintenance' / 'skills' / 'offensive-cves' / 'SKILL.md',
        ]
        expected = [
            CANONICAL_AGENTS,
            CANONICAL_BRAIN / 'SKILL.md',
            CANONICAL_BRAIN / 'SKILL.md',
            CANONICAL_BRAIN / 'SKILL.md',
            CANONICAL_SKILLS / 'offensive-cves' / 'SKILL.md',
        ]
        for alias, target in zip(aliases, expected):
            self.assertTrue(alias.exists(), alias)
            self.assertEqual(alias.resolve(), target.resolve())
            self.assertEqual(alias.read_bytes(), target.read_bytes())

    def test_installers_resolve_canonical_sources(self):
        sys.path.insert(0, str(REPO / 't3-code' / 'harness-maintenance'))
        import importlib.util
        maintain_spec = importlib.util.spec_from_file_location(
            'maintain', REPO / 't3-code' / 'harness-maintenance' / 'maintain.py')
        maintain = importlib.util.module_from_spec(maintain_spec)
        maintain_spec.loader.exec_module(maintain)
        install_spec = importlib.util.spec_from_file_location(
            'install_skills', REPO / 't3-code' / 'harness-maintenance' / 'install-skills.py')
        installer = importlib.util.module_from_spec(install_spec)
        install_spec.loader.exec_module(installer)
        self.assertEqual(maintain.shared_skill_dir().resolve(), CANONICAL_BRAIN.resolve())
        self.assertEqual(installer.skill_source().resolve(), CANONICAL_SKILLS.resolve())


class LauncherSharedWiringTests(unittest.TestCase):
    def _stub(self, path, body):
        path.write_text(body)
        path.chmod(path.stat().st_mode | stat.S_IEXEC)
        return path

    def test_grok_openrouter_and_vast_export_the_same_canonical_paths(self):
        expected_agents = str(CANONICAL_AGENTS.resolve())
        expected_skills = str(CANONICAL_SKILLS.resolve())
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            grok_bin = self._stub(root / 'grok', '#!/bin/sh\nprintf "AGENTS=%s\\nSKILLS=%s\\n" "$HARNESS_AGENTS_MD" "$HARNESS_SKILLS_DIR"\n')
            grok = subprocess.run(
                [str(REPO / 'harnesses' / 'grok' / 'grok-harness'), '--version'],
                capture_output=True, text=True,
                env={**os.environ, 'HARNESS_GROK_BIN': str(grok_bin)})
            self.assertEqual(grok.returncode, 0, grok.stderr)
            self.assertIn(f'AGENTS={expected_agents}', grok.stdout)
            self.assertIn(f'SKILLS={expected_skills}', grok.stdout)

            openrouter_root = root / 'openrouter'
            openrouter_root.mkdir()
            shutil.copy2(REPO / 'harnesses' / 'openrouter' / 'pi-openrouter', openrouter_root / 'pi-openrouter')
            cli = openrouter_root / 'runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
            cli.parent.mkdir(parents=True)
            cli.write_text('console.log("unused")\n')
            node = self._stub(
                root / 'node',
                '#!/bin/sh\nprintf "AGENTS=%s\\nSKILLS=%s\\n" "$HARNESS_AGENTS_MD" "$HARNESS_SKILLS_DIR"\n')
            # The copied launcher resolves repo as ../.. from harnesses/openrouter.
            # Run the in-repo launcher so canonical paths resolve.
            openrouter = subprocess.run(
                [str(REPO / 'harnesses' / 'openrouter' / 'pi-openrouter'), '--version'],
                capture_output=True, text=True,
                env={**os.environ, 'NODE_BIN': str(node), 'HARNESS_ENSURE': '0',
                     'PI_CODING_AGENT_DIR': str(root / 'pi-openrouter-home')})
            self.assertEqual(openrouter.returncode, 0, openrouter.stderr)
            self.assertIn(f'AGENTS={expected_agents}', openrouter.stdout)
            self.assertIn(f'SKILLS={expected_skills}', openrouter.stdout)

            vast_root = root / 't3-code'
            vast_root.mkdir()
            shutil.copy2(REPO / 't3-code' / 'pi-vast', vast_root / 'pi-vast')
            shutil.copy2(REPO / 't3-code' / 'models.json', vast_root / 'models.json')
            vast_cli = vast_root / 'runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'
            vast_cli.parent.mkdir(parents=True)
            vast_cli.write_text('console.log("unused")\n')
            # Copied pi-vast resolves shared/ from its parent. Point it at the real repo
            # by running the in-repo launcher.
            vast = subprocess.run(
                [sys.executable, str(REPO / 't3-code' / 'pi-vast'), '--version'],
                capture_output=True, text=True,
                env={**os.environ, 'NODE_BIN': str(node), 'LLAMA_API_KEY': 'test-key',
                     'VAST_ENV_FILE': str(root / 'missing.env')})
            self.assertEqual(vast.returncode, 0, vast.stderr)
            self.assertIn(f'AGENTS={expected_agents}', vast.stdout)
            self.assertIn(f'SKILLS={expected_skills}', vast.stdout)


if __name__ == '__main__':
    unittest.main()
