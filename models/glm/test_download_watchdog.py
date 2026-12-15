"""Offline checks for recovery, resume and checksum handling in start.sh."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


START = Path(__file__).with_name("start.sh")
PAYLOAD = b"GGUF-test-payload"
FAKE_CURL = r'''#!/usr/bin/python3
import os, pathlib, sys, time
args = sys.argv[1:]
assert args[args.index('-C') + 1] == '-'
p = pathlib.Path(args[args.index('-o') + 1])
counter = pathlib.Path('attempts')
n = int(counter.read_text()) + 1 if counter.exists() else 1
counter.write_text(str(n))
payload = b'GGUF-test-payload'
mode = os.environ['TEST_MODE']
if mode == 'stall' and n == 1:
    p.write_bytes(payload[:3])
    time.sleep(60)
elif mode == 'stall':
    assert p.read_bytes() == payload[:3], 'partial file lost'
    pathlib.Path('resumed').touch()
    with p.open('ab') as f:
        f.write(payload[3:])
elif mode == 'progress':
    with p.open('wb') as f:
        for value in payload:
            f.write(bytes([value]))
            f.flush()
            time.sleep(0.2)
else:
    p.write_bytes(b'X' * len(payload))
'''


class DownloadWatchdogTests(unittest.TestCase):
    def run_fetch(self, mode):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        curl = root / "bin" / "curl"
        curl.parent.mkdir()
        curl.write_text(FAKE_CURL)
        curl.chmod(0o755)
        script = root / "fetch.sh"
        script.write_text(START.read_text().split("\npids=()", 1)[0] +
                          '\nfetch sample.gguf "$TEST_SIZE" "$TEST_SHA"\n')
        env = dict(os.environ, PATH=f"{curl.parent}:{os.environ['PATH']}",
                   MODEL_ROOT=str(root), MODEL_REVISION="test", LLAMA_API_KEY="test",
                   DOWNLOAD_CHECK_INTERVAL="1", DOWNLOAD_STALL_TIMEOUT="2",
                   DOWNLOAD_RETRY_DELAY="1", DOWNLOAD_MAX_ATTEMPTS="2",
                   TEST_MODE=mode, TEST_SIZE=str(len(PAYLOAD)),
                   TEST_SHA=hashlib.sha256(PAYLOAD).hexdigest())
        result = subprocess.run(["bash", str(script)], env=env, capture_output=True,
                                text=True, timeout=20)
        return root, result

    def test_stalled_transfer_resumes_partial_file(self):
        root, result = self.run_fetch("stall")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("stalled; terminating curl", result.stderr)
        self.assertEqual((root / "attempts").read_text(), "2")
        self.assertTrue((root / "resumed").exists())
        self.assertTrue((root / "sample.gguf.ok").exists())
        self.assertEqual((root / "sample.gguf").read_bytes(), PAYLOAD)

    def test_growing_transfer_is_not_restarted(self):
        root, result = self.run_fetch("progress")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((root / "attempts").read_text(), "1")
        self.assertNotIn("stalled; terminating curl", result.stderr)
        self.assertTrue((root / "sample.gguf.ok").exists())

    def test_corrupt_file_cannot_be_marked_verified(self):
        root, result = self.run_fetch("corrupt")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("sha256 mismatch", result.stderr)
        self.assertFalse((root / "sample.gguf.ok").exists())
        self.assertFalse((root / "sample.gguf").exists())


if __name__ == "__main__":
    unittest.main()
