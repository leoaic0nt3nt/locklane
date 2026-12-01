#!/usr/bin/env python3
"""Boot a dedicated gateway with no persisted peers. Systemd runs this once per boot."""
import ipaddress
import json
from pathlib import Path
import subprocess

base = Path('/etc/locklane')
config = json.loads((base / 'access.json').read_text())
wan = (base / 'wan').read_text().strip()
def run(*args, **kw):
    return subprocess.run(args, check=True, **kw)

for slot in config['gateway']['slots']:
    ip = ipaddress.IPv4Address(slot['egress'])
    run('ip', 'address', 'replace', f'{ip}/32', 'dev', wan)
run('wg-quick', 'up', 'llwg0')
try:
    run('/usr/lib/locklane/provision-managed-gateway.py', base / 'access.json', '--wan', wan, '--apply')
except BaseException:
    run('wg-quick', 'down', 'llwg0')
    raise
