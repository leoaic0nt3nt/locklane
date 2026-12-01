#!/usr/bin/env python3
"""Stage and verify a release on a dedicated host with a previously verified SSH key."""
import argparse
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import secrets
import shlex
import subprocess
import tarfile
import tempfile
from urllib.request import urlopen

parser=argparse.ArgumentParser()
parser.add_argument('bundle',type=Path)
parser.add_argument('inventory',type=Path,help='tofu output -json gateway')
parser.add_argument('--domain',required=True)
parser.add_argument('--mode',choices=['closed','test','live'],default='closed')
parser.add_argument('--price',type=int,default=2490)
parser.add_argument('--vat-code',type=int)
parser.add_argument('--tax-system-code',type=int)
parser.add_argument('--shop-env',type=Path)
parser.add_argument('--apply',action='store_true')
args=parser.parse_args()
domain=args.domain
if not re.fullmatch(r'(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}',domain):
    parser.error('expected a public hostname')
inventory=json.loads(args.inventory.read_text())
endpoint=ipaddress.IPv4Address(inventory['endpoint'])
digest=hashlib.sha256(args.bundle.read_bytes()).hexdigest()
if digest!=Path(str(args.bundle)+'.sha256').read_text().split()[0]:
    parser.error('server archive checksum mismatch')
with tempfile.TemporaryDirectory() as work:
    tmp=Path(work)
    with tarfile.open(args.bundle) as archive:
        archive.extractall(tmp,filter='data')
    folders=list(tmp.glob('Locklane-Server-linux-*'))
    if len(folders)!=1:parser.error('expected one server directory')
    kit=folders[0]
    cfg=dict(inventory,domain=domain,release=json.loads((kit/'release.json').read_text()))
    if args.mode!='closed':
        if not args.vat_code or not 1<=args.vat_code<=12 or not 1<=args.price<=100000:
            parser.error('supply the receipt VAT code and price')
        if not args.shop_env or not args.shop_env.is_file():
            parser.error('supply the secret file for this shop')
        if args.shop_env.stat().st_mode & 0o077:
            parser.error('shop credential file must be private (chmod 600)')
        fields=set()
        for line in args.shop_env.read_text().splitlines():
            if not line.strip():continue
            match=re.fullmatch(r'(LOCKLANE_SHOP_ID|LOCKLANE_SHOP_KEY)=([A-Za-z0-9_:.\-]+)',line)
            if not match or match[1] in fields:parser.error('unexpected or empty shop.env field')
            fields.add(match[1])
        if len(fields)!=2:parser.error('shop.env needs both shop ID and shop key')
        billing=dict(origin='https://'+domain,price_rub=args.price,vat_code=args.vat_code,test=args.mode=='test')
        if args.tax_system_code:billing['tax_system_code']=args.tax_system_code
        cfg['billing']=billing
    settings=tmp/'settings.json';settings.write_text(json.dumps(cfg))
    subprocess.run(['python3',kit/'install-pilot.py',settings,'--check'],check=True)
    if not args.apply:
        print(f'Plan ready for {endpoint}, mode={args.mode}. No remote changes.')
        raise SystemExit(0)
    target='root@'+str(endpoint)
    opts=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=12']
    def ssh(command):
        subprocess.run(['ssh',*opts,target,command],check=True)
    def copy(source,dest):
        subprocess.run(['scp',*opts,source,target+':'+dest],check=True)
    remote='/root/.locklane-stage-'+secrets.token_hex(8)
    ssh("cloud-init status --wait >/dev/null && grep -qx locklane-managed /etc/locklane-dedicated && install -d -m 700 "+remote)
    try:
        copy(args.bundle,remote+'/bundle.tar.gz')
        copy(settings,remote+'/settings.json')
        ssh(f"cd {remote} && echo '{digest}  bundle.tar.gz' | sha256sum -c - && tar -xzf bundle.tar.gz")
        if args.mode!='closed':
            copy(args.shop_env,remote+'/shop.env')
            ssh(f"install -d -m 700 /etc/locklane && install -m 600 {remote}/shop.env /etc/locklane/shop.env")
        ssh(f"cd {remote}/{shlex.quote(kit.name)} && python3 install-pilot.py ../settings.json")
    finally:
        ssh('rm -rf -- '+remote)
    with urlopen('https://'+domain+'/v1/release',timeout=15) as resp:
        if json.load(resp)['version']!=cfg['release']['version']:
            raise SystemExit('public service version differs from the release')
    if args.mode!='closed':
        with urlopen('https://'+domain+'/buy',timeout=15) as resp:
            if 'Оформить заказ'.encode() not in resp.read():
                raise SystemExit('public checkout page unavailable')
    print(f'Public HTTPS service verified at https://{domain} (mode={args.mode})')
