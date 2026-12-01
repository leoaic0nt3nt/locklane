#!/usr/bin/env python3
"""Build a self-contained macOS or Windows managed launcher archive."""
import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit
import zipfile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--access-url", required=True)
parser.add_argument("--platform", required=True, choices=["darwin-arm64", "darwin-amd64", "windows-amd64", "windows-arm64"])
parser.add_argument("--signed", action="store_true", help="produce a signed, distributable DMG or Windows setup executable")
parser.add_argument("--output", type=Path, default=root / "dist")
args = parser.parse_args()
try:
    url = urlsplit(args.access_url)
    local_preview = url.scheme == "http" and ipaddress.IPv4Address(url.hostname or "").is_loopback
except ValueError:
    local_preview = False
    url = urlsplit(args.access_url)
if (url.scheme != "https" and not local_preview) or not url.netloc or url.username or url.query or url.fragment:
    parser.error("use an HTTPS access service or a loopback preview")
if re.search(r"[\s'\"]", args.access_url):
    parser.error("invalid service URL")
go = os.environ.get("GO", "go")
system, architecture = args.platform.split("-")
if args.signed and (local_preview or platform.system() != {"darwin":"Darwin","windows":"Windows"}[system]):
    parser.error("signed releases require a public HTTPS service and the corresponding native build host")
if args.signed:
    required = ["LOCKLANE_MAC_IDENTITY","LOCKLANE_NOTARY_PROFILE"] if system == "darwin" else ["LOCKLANE_WINDOWS_CERT","LOCKLANE_TIMESTAMP_URL"]
    if any(not os.environ.get(key) for key in required):
        parser.error("missing signing configuration: " + ", ".join(required))
name = "LOCKLANE-Managed-" + args.platform + ("-preview" if local_preview else "")
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
extension = (".dmg" if system == "darwin" else "-Setup.exe") if args.signed else ".zip"
archive = out / (name + extension)
with tempfile.TemporaryDirectory() as work:
    package = Path(work) / name
    package.mkdir()
    if system == "darwin":
        app = package / "Locklane Managed.app"
        binary = app / "Contents/MacOS/Locklane"
        binary.parent.mkdir(parents=True)
        resources = app / "Contents/Resources"
        resources.mkdir()
        shutil.copyfile(root / "docs/Locklane.icns", resources / "Locklane.icns")
        launcher = binary.parent / "Launch"
        launcher.write_text('#!/bin/sh\ncd "$(dirname "$0")"\nexec ./Locklane\n')
        launcher.chmod(0o755)
        if args.signed:
            launcher.unlink()
        (app / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": "content.leo.locklane.managed",
            "CFBundleName": "Locklane Managed",
            "CFBundleExecutable": "Locklane" if args.signed else "Launch",
            "CFBundlePackageType": "APPL",
            "CFBundleIconFile": "Locklane",
            "CFBundleShortVersionString": "0.3.0",
            "LSUIElement": True,
        }))
    else:
        binary = package / "Locklane Managed.exe"
    env = dict(os.environ, GOOS=system, GOARCH=architecture, CGO_ENABLED="0")
    subprocess.run([go, "build", "-trimpath", "-buildvcs=false", "-ldflags", "-s -w -X main.accessURL=" + args.access_url, "-o", str(binary), "."],
                   cwd=root, env=env, check=True)
    installer_files = ["Install.command", "mac-guard.sh"] if system == "darwin" else ["Install.cmd", "Install.ps1", "windows-guard.ps1"]
    for filename in installer_files:
        dest = package / filename
        if filename.endswith(".ps1"):
            dest.write_text((root / "installer" / filename).read_text(), encoding="utf-8-sig")
        else:
            shutil.copy2(root / "installer" / filename, dest)
    for filename in ["LICENSE", "THIRD_PARTY.md"]:
        shutil.copyfile(root / filename, package / filename)
    shutil.copyfile(root / "docs/MANAGED.md", package / "Инструкция.md")
    shutil.copyfile(root / "docs/PILOT.md", package / "PILOT.md")
    shutil.copytree(root / "docs/licenses", package / "licenses")
    if args.signed and system == "darwin":
        signer = os.environ["LOCKLANE_MAC_IDENTITY"]
        with tempfile.TemporaryDirectory(dir=out) as staging:
            image = Path(staging) / archive.name
            for target in [binary, app]:
                subprocess.run(["codesign", "--force", "--options", "runtime", "--timestamp", "--sign", signer, str(target)], check=True)
            subprocess.run(["codesign", "--verify", "--deep", "--strict", "-R", "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", str(app)], check=True)
            subprocess.run(["hdiutil", "create", "-format", "UDZO", "-srcfolder", str(package), "-volname", "Locklane Managed", str(image)], check=True)
            subprocess.run(["codesign", "--timestamp", "--sign", signer, str(image)], check=True)
            reply = subprocess.check_output(["xcrun", "notarytool", "submit", str(image), "--keychain-profile", os.environ["LOCKLANE_NOTARY_PROFILE"], "--wait", "--output-format", "json"])
            if json.loads(reply).get("status") != "Accepted":
                raise SystemExit("Apple did not accept the disk image")
            subprocess.run(["xcrun", "stapler", "staple", str(image)], check=True)
            subprocess.run(["xcrun", "stapler", "validate", str(image)], check=True)
            os.replace(image, archive)
    elif args.signed:
        signtool = os.environ.get("SIGNTOOL", "signtool.exe")
        subprocess.run([signtool, "sign", "/sha1", os.environ["LOCKLANE_WINDOWS_CERT"], "/fd", "SHA256", "/tr", os.environ["LOCKLANE_TIMESTAMP_URL"], "/td", "SHA256", str(binary)], check=True)
        subprocess.run([signtool, "verify", "/pa", "/all", str(binary)], check=True)
        shutil.copyfile(binary, archive)
    elif system == "darwin" and platform.system() == "Darwin":
        subprocess.run(["codesign", "--force", "--sign", "-", str(binary)], check=True)
        subprocess.run(["codesign", "--force", "--sign", "-", str(app)], check=True)
        subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
        subprocess.run(["ditto", "-c", "-k", "--keepParent", str(package), str(archive)], check=True)
    else:
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as output:
            for file in sorted(package.rglob("*")):
                if file.is_file():
                    output.write(file, file.relative_to(package.parent))
with archive.open("rb") as file:
    digest = hashlib.file_digest(file, "sha256").hexdigest()
archive.with_suffix(".sha256").write_text(f"{digest}  {archive.name}\n")
print(archive)
