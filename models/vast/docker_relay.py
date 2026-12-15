#!/usr/bin/env python3
"""Expose the authenticated local DeepSeek relay on Docker's host bridge only."""
from http.server import ThreadingHTTPServer

import vastctl


if __name__ == "__main__":
    vastctl.TUNNEL_PORT = 18080
    server = ThreadingHTTPServer(("172.17.0.1", 18082), vastctl.make_relay_handler())
    server.daemon_threads = True
    print("Docker relay: http://172.17.0.1:18082 -> 127.0.0.1:18080", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
