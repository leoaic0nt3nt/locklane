#!/usr/bin/env python3
"""Install on the dedicated Debian host. Keep private keys out of deployment bundles."""
import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument('settings', type=Path)
parser.add_argument('--check', action='store_true')
args = parser.parse_args()
bundle = Path(__file__).resolve().parent
cfg = json.loads(args.settings.read_text())
domain = cfg['domain']
if not re.fullmatch(r'(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', domain):
    parser.error('expected a public hostname')
ips = [ipaddress.IPv4Address(ip) for ip in [cfg['endpoint'], *cfg['egress']]]
if len(ips) < 2 or len(ips) > 21 or len(set(ips)) != len(ips) or not all(i.is_global for i in ips):
    parser.error('provide one public endpoint and 1–20 distinct routed customer IPs')
release = cfg['release']
builds = release.get('builds', {})
for platform, build in builds.items():
    expected = {'darwin-arm64':'.dmg','darwin-amd64':'.dmg','windows-arm64':'-Setup.exe','windows-amd64':'-Setup.exe'}.get(platform)
    filename = f'LOCKLANE-Managed-{platform}{expected}'
    if not expected or build['download'] != f'https://{domain}/downloads/{filename}' or not re.fullmatch('[a-f0-9]{64}', build['sha256']):
        parser.error('unexpected signed artifact name or digest')
    path = bundle / 'downloads' / filename
    if hashlib.sha256(path.read_bytes()).hexdigest() != build['sha256']:
        parser.error('artifact digest mismatch')
billing = cfg.get('billing')
if billing and (billing.get('origin') != 'https://' + domain or not builds):
    parser.error('checkout requires signed downloads and the same HTTPS origin')
if args.check:
    print(f'Configuration checked: {domain}, {len(ips)-1} slot(s), {len(builds)} signed release entries')
    raise SystemExit(0)
if os.geteuid() != 0 or not Path('/etc/locklane-dedicated').is_file() or Path('/etc/locklane-dedicated').read_text().strip() != 'locklane-managed':
    parser.error('install on the dedicated Locklane host')
if not (bundle / 'locklane-access').is_file():
    parser.error('missing compiled Linux access service')
base = Path('/etc/locklane')
if billing and not (base / 'shop.env').is_file():
    parser.error('provision shop.env before enabling checkout')
def run(*args, **opts):
    return subprocess.run(args, check=True, **opts)
def write(dest, value, mode=0o600):
    dest = Path(dest)
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as f:
        f.write(value.encode())
        os.fchmod(f.fileno(), mode)
    os.replace(f.name, dest)
def install(src, dest, mode):
    run('install', '-m', mode, str(src), str(dest))
os.umask(0o077)
base.mkdir(mode=0o700, exist_ok=True)
maincfg = base / 'access.json'
old = json.loads(maincfg.read_text()) if maincfg.exists() else None
previous=[s['egress'] for s in old['gateway']['slots']] if old else []
if old and (previous != cfg['egress'][:len(previous)] or old['gateway']['endpoint'] != cfg['endpoint'] + ':51820'):
    parser.error('existing pool differs; perform a planned gateway migration')
env = dict(os.environ, DEBIAN_FRONTEND='noninteractive')
run('apt-get', 'update', env=env)
run('apt-get', 'install','-y','wireguard-tools','iptables','ipset','caddy','iproute2',env=env)
wan = (base/'wan').read_text().strip() if old else None
if not old:
    # On a fresh host the route to a newly assigned floating IP can already be local.
    routes = json.loads(run('ip','-j','-4','route','show','default',capture_output=True,text=True).stdout)
    wan = min(routes,key=lambda item:item.get('metric',0))['dev']
if not re.fullmatch(r'[A-Za-z0-9_.-]{1,15}',wan):
    parser.error('invalid WAN device')
wg = Path('/etc/wireguard/llwg0.conf')
if not wg.exists():
    key=run('wg','genkey',capture_output=True,text=True).stdout.strip()
    write(wg,f'[Interface]\nAddress = 10.177.9.1/24\nListenPort = 51820\nPrivateKey = {key}\n')
keys=re.findall(r'^PrivateKey\s*=\s*(\S+)$',wg.read_text(),re.M)
if len(keys)!=1:parser.error('expected one server key')
pub=run('wg','pubkey',input=keys[0]+'\n',capture_output=True,text=True).stdout.strip()
config={'gateway':{'endpoint':str(ips[0])+':51820','public_key':pub,'slots':[{'address':f'10.177.9.{n}','egress':str(ip)} for n,ip in enumerate(ips[1:],2)]},'release':release,'interface':'llwg0','active_set':'ll_peers'}
if billing:config['billing']=billing
if old and (old['gateway']['public_key']!=pub or old['gateway']['slots']!=config['gateway']['slots'][:len(previous)]):
    parser.error('existing gateway identity changed')
if old and len(previous)<len(cfg['egress']) and subprocess.run(['systemctl','is-active','--quiet','locklane-gateway.service']).returncode==0:
    for slot in config['gateway']['slots'][len(previous):]:
        run('ip','address','replace',slot['egress']+'/32','dev',wan)
        rule=['-o',wan,'-s',slot['address']+'/32','-j','SNAT','--to-source',slot['egress']]
        check=subprocess.run(['iptables','-w','-t','nat','-C','POSTROUTING',*rule],capture_output=True)
        if check.returncode:
            run('iptables','-w','-t','nat','-I','POSTROUTING','1',*rule)

if not (base/'service.env').exists():
    if old:parser.error('restore existing service.env before resuming')
    write(base/'service.env',f'LOCKLANE_ACCESS_SECRET={secrets.token_urlsafe(48)}\nLOCKLANE_ADMIN_PASSWORD={secrets.token_urlsafe(32)}\n')
test_mode=bool(billing and billing.get('test'))
database='/var/lib/locklane/preview.json' if test_mode else '/var/lib/locklane/licenses.json'
write(base/'mode.env',f'LOCKLANE_PREVIEW={str(test_mode).lower()}\nLOCKLANE_DB={database}\n')
write(maincfg,json.dumps(config,indent=2));write(base/'wan',wan)
write('/etc/sysctl.d/85-locklane-managed.conf','net.ipv4.ip_forward=1\n',0o644)
run('sysctl','-p','/etc/sysctl.d/85-locklane-managed.conf')
lib=Path('/usr/lib/locklane');lib.mkdir(mode=0o755,exist_ok=True)
for name in ['locklane-access','provision-managed-gateway.py','gateway-boot.py']:install(bundle/name,lib/name,'0755')
for service in ['locklane-access.service','locklane-gateway.service']:install(bundle/service,Path('/etc/systemd/system')/service,'0644')
downloads=Path('/srv/locklane/downloads')
run('install','-d','-m','0755','/srv/locklane',str(downloads))
for item in builds.values():
    name=item['download'].rsplit('/',1)[1]
    install(bundle/'downloads'/name,downloads/name,'0644')
caddy=Path('/etc/caddy/Caddyfile')
if not old and caddy.exists():
    shutil.copyfile(caddy,base/'Caddyfile.before')
write(caddy,domain+''' {
    @private path /admin /admin/*
    respond @private 404
    handle_path /downloads/* {
        root * /srv/locklane/downloads
        file_server
    }
    handle {
        redir / /buy 302
        reverse_proxy 127.0.0.1:17874
    }
}
''',0o644)
run('caddy','validate','--config',str(caddy),'--adapter','caddyfile')
run('systemctl','daemon-reload')
run('systemctl','enable','--now','locklane-gateway.service','caddy')
run('systemctl','enable','locklane-access.service')
run('systemctl','restart','locklane-access.service')
run('systemctl','reload','caddy')
run('systemctl','is-active','--quiet','locklane-access.service')
print('Gateway service started. Verify public DNS, TLS and a test payment before enabling live checkout.')
