#!/usr/bin/python3
"""Bridge a real guest PTY to the authenticated local launcher."""
import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import termios

child, master = pty.fork()
if child == 0:
    os.environ["TERM"] = "xterm-256color"
    os.execv("/usr/local/bin/locklane-run", ["locklane-run"])

def resize(cols, rows):
    if 2 <= cols <= 400 and 2 <= rows <= 200:
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

def forward(fd, data):
    while data:
        data = data[os.write(fd, data):]

pending = b""
resize(100, 30)
try:
    while True:
        readable, _, _ = select.select([0, master], [], [])
        if master in readable:
            try:
                output = os.read(master, 16384)
            except OSError as error:
                if error.errno == errno.EIO:
                    break
                raise
            if not output:
                break
            forward(1, output)
        if 0 in readable:
            data = os.read(0, 16384)
            if not data:
                break
            pending += data
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                if len(line) > 32768:
                    raise ValueError("terminal input too large")
                message = json.loads(line)
                if "data" in message:
                    forward(master, base64.b64decode(message["data"], validate=True))
                else:
                    resize(int(message["cols"]), int(message["rows"]))
            if len(pending) > 32768:
                raise ValueError("terminal input too large")
finally:
    os.close(master)
    try:
        os.kill(child, signal.SIGHUP)
    except ProcessLookupError:
        pass
    os.waitpid(child, 0)
