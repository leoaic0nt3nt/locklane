#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
destination="${1:-$root/dist/cage-macos-$(uname -m)}"
mkdir -p "$destination"
destination="$(cd "$destination" && pwd)"

export CAGE_BUILD_OUTPUT="$destination/LOCKLANE Cage.app"
if [[ "$(uname -sm)" == "Darwin arm64" && -z "${LOCKLANE_CAGE_GUEST_APP:-}" ]]; then
  # Reuse the matching, signed guest kit and its corresponding-source archive.
  # The Russian host executable and interface are rebuilt from this checkout.
  work="$(mktemp -d)"
  cleanup() {
    if [[ -n "${mounted:-}" ]]; then hdiutil detach "$work/mount" >/dev/null || return; fi
    rm -rf "$work"
  }
  trap cleanup EXIT
  curl -fL --retry 2 https://github.com/Lee-xeo/Claude-Cage/releases/download/v0.1.8/Cage-0.1.8-macos-arm64.dmg -o "$work/Cage.dmg"
  printf '%s  %s\n' a6e8c6d241a4831e118e692f66586fdad322c1578f9bf16b3da9b212a7d35847 "$work/Cage.dmg" | shasum -a 256 -c -
  mkdir "$work/mount"
  hdiutil attach -readonly -nobrowse -mountpoint "$work/mount" "$work/Cage.dmg" >/dev/null
  mounted=1
  export LOCKLANE_CAGE_GUEST_APP="$work/mount/Cage.app"
fi
bash "$root/third_party/claude-cage/scripts/build-app.sh" --locklane
