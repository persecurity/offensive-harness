"""Local integration check: a dead SSH forward must not remove the API listener."""
import http.client
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


FORWARD = r'''
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os, pathlib, sys, threading, time
port, root = int(sys.argv[1]), pathlib.Path(sys.argv[2])
counter = root / 'generation'
generation = int(counter.read_text()) + 1 if counter.exists() else 1
counter.write_text(str(generation))
if generation > 1:
    time.sleep(0.4)
class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *args): pass
    def do_GET(self):
        self.send_response(200)
        if self.path == '/truncated':
            self.send_header('Transfer-Encoding', 'chunked')
            self.end_headers()
            self.wfile.write(b'3\r\nabc\r\n')
            self.wfile.flush()
            self.close_connection = True
        else:
            body = b'{"status":"ok"}'
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
(root / 'child_pid').write_text(str(os.getpid()))
def die_on_request():
    while not (root / 'disconnect').exists(): time.sleep(0.02)
    os._exit(33)
if generation == 1:
    threading.Thread(target=die_on_request, daemon=True).start()
server.serve_forever()
'''


class RelayReconnectTests(unittest.TestCase):
    def test_reconnect_keeps_listener_and_reports_truncated_stream(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            local_port, forward_port = free_port(), free_port()
            while forward_port == local_port:
                forward_port = free_port()
            forward = root / "forward.py"
            forward.write_text(FORWARD)
            module_dir = str(Path(__file__).resolve().parent.parent / "vast")
            runner = (
                f"import sys; sys.path.insert(0, {module_dir!r}); import vastctl as v; "
                f"v.LOCAL_PORT={local_port}; v.TUNNEL_PORT={forward_port}; "
                f"v.run_reconnecting_tunnel_with_relay("
                f"[{sys.executable!r}, {str(forward)!r}, {str(forward_port)!r}, {temp!r}], "
                "reconnect_delay=0.2)"
            )
            process = subprocess.Popen([sys.executable, "-u", "-c", runner],
                                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                       text=True, start_new_session=True)
            try:
                url = f"http://127.0.0.1:{local_port}/health"
                deadline = time.monotonic() + 10
                while True:
                    try:
                        with urllib.request.urlopen(url, timeout=1) as response:
                            self.assertEqual(response.read(), b'{"status":"ok"}')
                        break
                    except (urllib.error.URLError, OSError):
                        if time.monotonic() >= deadline:
                            self.fail("Test forward did not become ready")
                        time.sleep(0.02)
                (root / "disconnect").touch()
                saw_unavailable = False
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline:
                    try:
                        with urllib.request.urlopen(url, timeout=1) as response:
                            response.read()
                            if saw_unavailable:
                                break
                    except urllib.error.HTTPError as error:
                        self.assertEqual(error.code, 502)
                        error.close()
                        saw_unavailable = True
                    except (urllib.error.URLError, OSError) as error:
                        self.fail(f"Local listener disappeared during reconnect: {error}")
                    time.sleep(0.02)
                else:
                    self.fail("Forward did not recover")
                self.assertTrue(saw_unavailable)
                self.assertIsNone(process.poll())
                self.assertEqual((root / "generation").read_text(), "2")

                connection = http.client.HTTPConnection("127.0.0.1", local_port, timeout=2)
                try:
                    connection.request("GET", "/truncated")
                    response = connection.getresponse()
                    self.assertEqual(response.status, 200)
                    with self.assertRaises(http.client.IncompleteRead) as interrupted:
                        response.read()
                    self.assertEqual(interrupted.exception.partial, b"abc")
                finally:
                    connection.close()
            finally:
                process.send_signal(signal.SIGINT)
                try:
                    output, _ = process.communicate(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    output, _ = process.communicate()
            self.assertEqual(process.returncode, 0, output)
            self.assertNotIn("Traceback", output)
            with self.assertRaises(ProcessLookupError):
                os.kill(int((root / "child_pid").read_text()), 0)


if __name__ == "__main__":
    unittest.main()
