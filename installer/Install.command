#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ $EUID = 0 ]]; then echo 'Запусти установщик из своего обычного аккаунта.' >&2; exit 1; fi
echo 'Locklane установит лаунчер, добавит запуск при входе и настроит запрет обычного Claude Desktop. Сохрани работу в Claude перед продолжением.'
work=$(mktemp -d)
image_mounted=false
cleanup() { if "$image_mounted"; then /usr/bin/hdiutil detach "$work/docker" >/dev/null || return; fi; rm -rf "$work"; }
trap cleanup EXIT
if [[ ! -d /Applications/Docker.app ]]; then
    case "$(uname -m)" in arm64) arch=arm64;; x86_64) arch=amd64;; *) exit 1;; esac
    curl -fLSs --retry 2 -o "$work/docker.dmg" "https://desktop.docker.com/mac/main/$arch/Docker.dmg"
    mkdir "$work/docker"; /usr/bin/hdiutil attach -nobrowse -readonly -mountpoint "$work/docker" "$work/docker.dmg" >/dev/null; image_mounted=true
    /usr/bin/codesign --verify --deep --strict -R 'anchor apple generic and certificate leaf[subject.OU] = "9BNSXJN65R" and identifier "com.docker.docker"' "$work/docker/Docker.app"
    sudo /usr/bin/ditto "$work/docker/Docker.app" /Applications/Docker.app
fi
if [[ ! -x /Applications/Santa.app/Contents/MacOS/santactl ]]; then
    curl -fLSs --retry 2 -o "$work/santa.pkg" 'https://github.com/northpolesec/santa/releases/download/2026.10/santa-2026.10.pkg'
    echo "9e400e1b91ddaaa62a1ca33c4972a9b2afce870ced90f6df5b591c73a2405ebf  $work/santa.pkg" | /usr/bin/shasum -a 256 -c -
    /usr/sbin/pkgutil --check-signature "$work/santa.pkg" >/dev/null
    sudo /usr/sbin/installer -pkg "$work/santa.pkg" -target /
fi
sudo /bin/bash mac-guard.sh install
/bin/bash mac-guard.sh check
if ! /usr/bin/git --version >/dev/null 2>&1; then
    /usr/bin/xcode-select --install || true
    echo 'Закончи установку инструментов Git от Apple и повтори запуск.' >&2; exit 1
fi
dest="$HOME/Applications/Locklane Managed.app"
mkdir -p "$HOME/Applications" "$HOME/Library/LaunchAgents"
if [[ -e "$dest" && "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$dest/Contents/Info.plist")" != content.leo.locklane.managed ]]; then echo 'Путь установки занят другим приложением.' >&2; exit 1; fi
/usr/bin/codesign --verify --deep --strict 'Locklane Managed.app'
/usr/bin/ditto 'Locklane Managed.app' "$dest"
/usr/bin/codesign --verify --deep --strict "$dest"
label=content.leo.locklane.managed.login
plist="$HOME/Library/LaunchAgents/$label.plist"
/usr/bin/plutil -create xml1 "$work/login.plist"
/usr/bin/plutil -insert Label -string "$label" "$work/login.plist"
/usr/bin/plutil -insert ProgramArguments -array "$work/login.plist"
/usr/bin/plutil -insert ProgramArguments.0 -string "$dest/Contents/MacOS/Locklane" "$work/login.plist"
/usr/libexec/PlistBuddy -c 'Add :ProgramArguments:1 string --background' "$work/login.plist"
/usr/bin/plutil -insert RunAtLoad -bool true "$work/login.plist"
/usr/bin/plutil -insert LimitLoadToSessionType -string Aqua "$work/login.plist"
/usr/bin/install -m 600 "$work/login.plist" "$plist"
domain="gui/$(id -u)"
/bin/launchctl enable "$domain/$label"
/bin/launchctl print "$domain/$label" >/dev/null 2>&1 || /bin/launchctl bootstrap "$domain" "$plist"
open -g -a Docker
open "$dest"
echo 'Открой Locklane, введи ключ и выбери проект.'
