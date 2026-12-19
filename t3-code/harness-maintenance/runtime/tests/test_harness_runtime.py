"""Regression tests for explicit state, offline outbox and query selection."""
import asyncio
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
import os
from concurrent.futures import ThreadPoolExecutor

ROOT=Path(__file__).resolve().parents[1]
FIXTURES=Path(__file__).resolve().parent/'fixtures'
REPO=ROOT.parents[2]
sys.path.insert(0,str(FIXTURES))
sys.path.insert(0,str(ROOT/'scripts'))
from engagement import connect

def runtime_or_fixture(*parts):
    candidate=ROOT.joinpath(*parts)
    if candidate.exists():
        return candidate
    fixture=FIXTURES.joinpath(parts[-1])
    if fixture.exists():
        return fixture
    repo_candidate=REPO.joinpath(*parts)
    if repo_candidate.exists():
        return repo_candidate
    return candidate

query_path=runtime_or_fixture('scripts','graphiti-query.py')
spec=importlib.util.spec_from_file_location('query',query_path)
query=importlib.util.module_from_spec(spec)
spec.loader.exec_module(query)


class EngagementTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db=Path(self.temp.name)/'state.sqlite'

    def cli(self,*args,ok=True):
        env={**os.environ,'PYTHONPATH':os.pathsep.join([str(FIXTURES),str(ROOT),os.environ.get('PYTHONPATH','')])}
        result=subprocess.run([sys.executable,str(ROOT/'scripts/engagement.py'),'--db',str(self.db),*args],text=True,capture_output=True,env=env)
        self.assertEqual(result.returncode,0 if ok else 2,result.stderr)
        return json.loads(result.stdout) if ok else result.stderr

    def test_same_host_separate_engagements_and_no_silent_reuse(self):
        a=self.cli('init','--scope','lab.test')
        b=self.cli('init','--scope','lab.test')
        self.assertNotEqual(a['group_id'],b['group_id'])
        self.cli('init','--id',a['id'],'--scope','other.test',ok=False)
        self.assertEqual(json.loads(self.cli('status','--engagement',a['id'])['engagement']['scope_json']),['lab.test'])

    def test_evidence_required_and_persists_across_processes(self):
        self.cli('init','--id','a','--scope','lab.test')
        common=['record','--engagement','a','--finding','f1','--hypothesis','test','--status','confirmed']
        self.cli(*common,ok=False)
        self.cli(*common,'--evidence','evidence/response.txt')
        data=self.cli('status','--engagement','a')
        self.assertEqual(data['findings'][0]['status'],'confirmed')
        self.assertEqual(json.loads(data['findings'][0]['evidence_json']),['evidence/response.txt'])
        self.assertEqual(self.db.stat().st_mode & 0o777,0o600)

    def test_checkpoint_survives_resume(self):
        self.cli('init','--id','a','--scope','lab.test')
        self.cli('checkpoint','--engagement','a','--phase','validation','--next-step','review response')
        self.assertEqual(self.cli('status','--engagement','a')['checkpoint']['next_step'],'review response')

    def test_outbox_offline_dedup_group_guard_and_ack_isolation(self):
        for eid in ['a','b']:self.cli('init','--id',eid,'--scope','lab.test')
        payload=Path(self.temp.name)/'payload.json'
        payload.write_text(json.dumps({'name':'fixture','episode_body':'sanitized fact'}))
        cmd=['queue','--engagement','a','--tool','add_memory','--arguments-file',str(payload)]
        self.cli(*cmd);self.cli(*cmd)
        rows=self.cli('outbox','--engagement','a')
        self.assertEqual(len(rows),1)
        self.assertEqual(json.loads(rows[0]['arguments_json'])['group_id'],'a')
        self.cli('ack','--engagement','b','--item',str(rows[0]['id']),ok=False)
        self.cli('ack','--engagement','a','--item',str(rows[0]['id']))
        self.assertEqual(self.cli('outbox','--engagement','a'),[])
        payload.write_text('{"group_id":"b"}')
        self.cli(*cmd,ok=False)

    def test_concurrent_writers_do_not_cross_engagements(self):
        for eid in ['a','b']:self.cli('init','--id',eid,'--scope','lab.test')
        def write(i):
            return self.cli('record','--engagement','a' if i%2==0 else 'b','--finding',f'f{i}',
                            '--hypothesis',f'h{i}','--status','observed')
        with ThreadPoolExecutor(max_workers=6) as pool:list(pool.map(write,range(12)))
        for eid in ['a','b']:
            findings=self.cli('status','--engagement',eid)['findings']
            self.assertEqual(len(findings),6)
            self.assertTrue(all(f['engagement_id']==eid for f in findings))

    def test_budget_cli_is_local_and_preserves_total_on_resume(self):
        self.cli('init','--id','budget-eng','--scope','lab.test')
        self.cli('budget','--engagement','budget-eng','--limit-usd','2.75',
                 '--authorization','operator message')
        result=self.cli('status','--engagement','budget-eng')
        self.assertEqual(result['strix_budget']['summary']['remaining_usd'],'2.75')
        self.cli('budget','--engagement','missing','--limit-usd','1',
                 '--authorization','operator message',ok=False)


class QueryTests(unittest.TestCase):
    def test_search_filters_but_host_lists_and_paginates(self):
        search=query.queries('search','group-a','Needle',10,20)
        self.assertTrue(all('CONTAINS "needle"' in q for _,q in search))
        self.assertTrue(all('ORDER BY' in q and 'SKIP 20 LIMIT 10' in q for _,q in search))
        self.assertTrue(all('CONTAINS' not in q for _,q in query.queries('host','group-a','',10,0)))

    def test_identifier_rejected_and_query_escaped(self):
        with self.assertRaises(ValueError):query.queries('host',"x' OR true",'',10,0)
        for term in ['a"b',"x' OR true",'a\\b','żółć']:
            encoded=json.dumps(term.lower(),ensure_ascii=False)
            self.assertIn('CONTAINS '+encoded,query.queries('search','safe',term,10,0)[0][1])
        with self.assertRaises(ValueError):query.queries('search','safe','',10,0)
        with self.assertRaises(ValueError):query.queries('host','safe','',201,0)


class LauncherTests(unittest.TestCase):
    def launch(self,code,args):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            source=ROOT/'grok-harness'
            if not source.exists():
                source=REPO/'harnesses/grok/grok-harness'
            launcher=root/'grok-harness';launcher.write_bytes(source.read_bytes());launcher.chmod(0o700)
            preflight=root/'ensure-harness.sh'
            preflight.write_text(f'#!/bin/sh\necho readiness\nexit {code}\n');preflight.chmod(0o700)
            native=root/'native';native.write_text('#!/bin/sh\necho native\n');native.chmod(0o700)
            return subprocess.run([str(launcher),*args],capture_output=True,text=True,
                                  env={**os.environ,'HARNESS_GROK_BIN':str(native)})

    def test_preflight_does_not_pollute_protocol_stdout(self):
        r=self.launch(0,['agent','stdio'])
        self.assertEqual(r.returncode,0)
        self.assertEqual(r.stdout,'native\n')
        self.assertEqual(r.stderr,'readiness\n')

    def test_failure_prevents_native_agent_launch(self):
        r=self.launch(3,['agent','stdio'])
        self.assertEqual(r.returncode,3)
        self.assertEqual(r.stdout,'')

    def test_graphiti_failure_allows_native_agent_in_degraded_mode(self):
        r=self.launch(10,['agent','stdio'])
        self.assertEqual(r.returncode,0)
        self.assertEqual(r.stdout,'native\n')
        self.assertEqual(r.stderr,'readiness\n')

    def test_metadata_probes_do_not_start_services(self):
        r=self.launch(3,['--version'])
        self.assertEqual(r.returncode,0)
        self.assertEqual(r.stderr,'')


class PreflightTests(unittest.TestCase):
    def run_preflight(self, hex_start=0, graph_start=0, hex_check=0, graph_check=0, status_exit=True):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            (root/'.venv/bin').mkdir(parents=True)
            (root/'scripts').mkdir()
            script=root/'ensure-harness.sh'
            script.write_bytes((ROOT/'ensure-harness.sh').read_bytes())
            script.chmod(0o700)
            calls=root/'calls'
            for component, code in [('hexstrike',hex_start),('graphiti',graph_start)]:
                starter=root/f'start-{component}.sh'
                starter.write_text(f'#!/bin/sh\necho start-{component} >> "$CALLS"\nexit {code}\n')
                starter.chmod(0o700)
            python=root/'.venv/bin/python'
            python.write_text('#!/bin/sh\necho check-"$3" >> "$CALLS"\n'
                              f'case "$3" in hexstrike) exit {hex_check};; graphiti) exit {graph_check};; esac\nexit 99\n')
            python.chmod(0o700)
            result=subprocess.run([str(script), *(["--status-exit-code"] if status_exit else [])],text=True,capture_output=True,
                                  env={**os.environ,'CALLS':str(calls)})
            return result, calls.read_text().splitlines()

    def test_graphiti_failure_is_degraded_and_retries_once(self):
        result,calls=self.run_preflight(graph_check=1)
        self.assertEqual(result.returncode,10,result.stderr)
        self.assertEqual(calls,['check-hexstrike','check-graphiti','check-graphiti'])
        self.assertIn('degraded',result.stderr)

    def test_session_start_hook_accepts_degraded_mode(self):
        result,calls=self.run_preflight(graph_check=1,status_exit=False)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('degraded',result.stderr)
        self.assertIn('check-hexstrike',calls)

    def test_graphiti_mcp_failure_is_degraded(self):
        result,calls=self.run_preflight(graph_check=1)
        self.assertEqual(result.returncode,10,result.stderr)
        self.assertEqual(calls.count('check-graphiti'),2)

    def test_required_hexstrike_failure_remains_fatal(self):
        result,calls=self.run_preflight(hex_check=1)
        self.assertEqual(result.returncode,1)
        self.assertEqual(calls.count('check-hexstrike'),2)
        self.assertNotIn('start-graphiti',calls)

    def test_all_components_ready(self):
        result,calls=self.run_preflight()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(calls,['check-hexstrike','check-graphiti'])

    def test_graphiti_exception_does_not_skip_hexstrike_protocol_check(self):
        spec=importlib.util.spec_from_file_location('preflight',runtime_or_fixture('scripts','check-harness-mcp.py'))
        module=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with patch.object(module,'check_hexstrike',new_callable=AsyncMock) as hex_check, \
             patch.object(module,'check_graphiti',new_callable=AsyncMock,side_effect=RuntimeError('offline')):
            with self.assertRaisesRegex(RuntimeError,'graphiti'):
                asyncio.run(module.check())
            hex_check.assert_awaited_once()


if __name__=='__main__':unittest.main()
