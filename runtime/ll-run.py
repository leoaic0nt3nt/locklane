#!/usr/bin/python3
"""Container-only launcher. The network firewall is the primary barrier."""
import contextlib, json, os, signal, subprocess, sys, threading, time
from guard_state import ready

if not ready():
    sys.exit('LOCKLANE: tunnel not verified; Claude was not started.')
child=subprocess.Popen(['claude',*sys.argv[1:]],start_new_session=True)
stop=threading.Event()

def stop_child(_signal, _frame):
    with contextlib.suppress(ProcessLookupError):
        os.killpg(child.pid, signal.SIGTERM)
    try:
        child.wait(timeout=1)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGKILL)
        child.wait()
    raise SystemExit(143)

signal.signal(signal.SIGHUP, stop_child)
signal.signal(signal.SIGTERM, stop_child)
def watch():
    while not stop.wait(.5):
        if not ready():
            print('\nLOCKLANE: connection revoked; ending this session.',file=sys.stderr)
            try: os.killpg(child.pid,signal.SIGTERM)
            except ProcessLookupError: pass
            if not stop.wait(1):
                try: os.killpg(child.pid,signal.SIGKILL)
                except ProcessLookupError: pass
            return
threading.Thread(target=watch,daemon=True).start()
try:
    code=child.wait()
except KeyboardInterrupt:
    os.killpg(child.pid,signal.SIGINT);code=child.wait()
finally:
    stop.set()
sys.exit(code)
