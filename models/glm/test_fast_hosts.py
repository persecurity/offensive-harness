"""Offline selection and rental-budget regression checks. No Vast calls are made."""
import contextlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import glmctl as g


def offer(**changes):
    row = dict(id=1, machine_id=100001, gpu_name="RTX PRO 6000 Max-Q", num_gpus=4,
               gpu_total_ram=391548, cpu_ram=515911, inet_down=8172.5,
               disk_bw=6556.4, dph_total=9.03059259, storage_cost=0.654,
               inet_down_cost=0.0377604, geolocation="Czechia, CZ")
    return row | changes


class FastHostTests(unittest.TestCase):
    def test_fast_excludes_slow_hosts_and_caps_full_disk_price(self):
        rows = [offer(), offer(id=2, dph_total=10.01), offer(id=3, disk_bw=2999),
                offer(id=4, inet_down=3999), offer(id=5, gpu_total_ram=260856),
                offer(id=6, cpu_ram=479999), offer(id=7, num_gpus=8)]
        with patch.object(g.v, "vast", return_value=rows) as api:
            result = g.offers(fast=True)
        self.assertEqual([o["id"] for o in result], [1])
        args = api.call_args.args
        self.assertIn("--storage", args)
        self.assertEqual(args[args.index("--storage") + 1], "260")
        self.assertIn("inet_down>=4000", args[2])
        self.assertIn("verified=true", args[2])

    def test_fast_prioritizes_transfer_time_over_cheapest_session(self):
        rows = [offer(id=1, inet_down=4000, dph_total=5),
                offer(id=2, inet_down=8000, dph_total=9)]
        with patch.object(g.v, "vast", return_value=rows):
            result = g.offers(fast=True)
        self.assertEqual([o["id"] for o in result], [2, 1])

    def test_machine_preference_does_not_fall_back_to_another_machine(self):
        with patch.object(g.v, "vast", return_value=[offer(), offer(id=2, machine_id=42)]) as api:
            result = g.offers(fast=True, machine_id=42)
        self.assertEqual([o["id"] for o in result], [2])
        self.assertIn("machine_id=42", api.call_args.args[2])

    def run_up(self, actual_price):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        state = Path(temp.name) / ".instance"
        row = offer(_session=27)
        responses = [{"new_contract": 123}, {"dph_total": actual_price}, "stopping instance 123"]
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(sys, "argv", ["glmctl.py", "up", "--fast"]))
            stack.enter_context(patch.object(g.v, "STATE", state))
            stack.enter_context(patch.object(g, "offers", return_value=[row]))
            stack.enter_context(patch.object(g.v, "env", return_value={"LLAMA_API_KEY": "test"}))
            stack.enter_context(patch.object(g.v, "ensure_llama_key", return_value="test"))
            api = stack.enter_context(patch.object(g.v, "vast", side_effect=responses))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            error = None
            try:
                g.main()
            except SystemExit as exc:
                error = str(exc)
        return state, api, error

    def test_fast_rental_runs_preflight_before_model_download(self):
        state, api, error = self.run_up(9.03)
        self.assertIsNone(error)
        args = api.call_args_list[0].args
        env = args[args.index("--env") + 1]
        onstart = args[args.index("--onstart-cmd") + 1]
        self.assertIn("PREFLIGHT_B64=", env)
        self.assertIn("bash /root/preflight.sh && exec bash /root/start.sh", onstart)
        self.assertEqual(state.read_text(), "123")
        self.assertEqual(api.call_args_list[1].args, ("show", "instance", "123"))

    def test_price_increase_stops_rental_and_keeps_record_for_cleanup(self):
        state, api, error = self.run_up(10.5)
        self.assertIn("instance stopped and recorded", error)
        self.assertEqual(api.call_args_list[-1].args, ("stop", "instance", "123"))
        self.assertEqual(state.read_text(), "123")


if __name__ == "__main__":
    unittest.main()
