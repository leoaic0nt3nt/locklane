#!/usr/bin/env python3
"""Package a Linux access service, host setup and signed-download manifest."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--arch',choices=['amd64','arm64'],default='amd64')
parser.add_argument('--downloads',type=Path,help='directory of native signed artifacts produced by package-managed.py --signed')
parser.add_argument('--domain',help='public HTTPS hostname for the release manifest')
args=parser.parse_args()
if bool(args.downloads)!=bool(args.domain):
    parser.error('specify --downloads and --domain together')
out=root/'dist'
out.mkdir(exist_ok=True)
name='Locklane-Server-linux-'+args.arch
dest=out/(name+'.tar.gz')
with tempfile.TemporaryDirectory() as td:
    folder=Path(td)/name
    folder.mkdir()
    for file in ['gateway-boot.py','install-pilot.py','locklane-gateway.service','locklane-access.service']:
        shutil.copy2(root/'ops'/file,folder/file)
    shutil.copytree(root/'ops'/'hetzner',folder/'hetzner',ignore=shutil.ignore_patterns('.terraform','*.tfstate*','*.tfvars'))
    shutil.copy2(root/'scripts/provision-managed-gateway.py',folder)
    shutil.copy2(root/'docs/PILOT.md',folder)
    shutil.copy2(root/'LICENSE',folder)
    subprocess.run([os.environ.get('GO','go'),'build','-trimpath','-buildvcs=false','-ldflags','-s -w','-o',str(folder/'locklane-access'),'./cmd/locklane-access'],cwd=root,env=dict(os.environ,GOOS='linux',GOARCH=args.arch,CGO_ENABLED='0'),check=True)
    release=json.loads((root/'scripts/managed-preview.json').read_text())['release']
    release['builds']={}
    if args.downloads:
        (folder/'downloads').mkdir()
        for platform in ['darwin-arm64','darwin-amd64','windows-amd64','windows-arm64']:
            suffix='.dmg' if platform.startswith('darwin') else '-Setup.exe'
            file=args.downloads/('LOCKLANE-Managed-'+platform+suffix)
            if not file.exists():continue
            actual=hashlib.sha256(file.read_bytes()).hexdigest()
            if file.with_suffix('.sha256').read_text().split()[0]!=actual:parser.error('signed release checksum mismatch')
            shutil.copyfile(file,folder/'downloads'/file.name)
            release['builds'][platform]={'download':f'https://{args.domain}/downloads/{file.name}','sha256':actual}
        if not release['builds']:parser.error('no signed installers found')
    (folder/'release.json').write_text(json.dumps(release,indent=2)+'\n')
    with tarfile.open(dest,'w:gz') as archive:archive.add(folder,arcname=name)
digest=hashlib.sha256(dest.read_bytes()).hexdigest()
(out/(dest.name+'.sha256')).write_text(f'{digest}  {dest.name}\n')
print(dest)
