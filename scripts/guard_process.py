"""Check process ownership before a signal. Require Linux pidfds."""
import os
import re
import select
import signal
import sys
from pathlib import Path


# Exit 3 means the process is gone. Other failures must preserve the record.
def guard(action, record):
    match = re.fullmatch(rb"([1-9][0-9]{0,6}) ([0-9a-f]{32})\n", record)
    if not match or int(match[1]) <= 1:
        return 2
    pid = int(match[1])
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        return 3
    try:
        poll = select.poll()
        poll.register(fd, select.POLLIN)
        if poll.poll(0):
            return 3
        proc = Path("/proc") / str(pid)
        if proc.stat().st_uid != os.geteuid():
            return 2
        if b"WRAPPER_INSTANCE=" + match[2] not in (proc / "environ").read_bytes().split(b"\0"):
            return 2
        if action == "check":
            print(pid)
            return 0
        if action != "stop":
            return 2
        for sig in (signal.SIGTERM, signal.SIGKILL):
            signal.pidfd_send_signal(fd, sig)
            if poll.poll(2000):
                return 0
        return 2
    except (FileNotFoundError, ProcessLookupError):
        return 3 if poll.poll(0) else 2
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        result = guard(sys.argv[1], sys.stdin.buffer.read(64))
    except (AttributeError, OSError):
        result = 2
    sys.exit(result)
