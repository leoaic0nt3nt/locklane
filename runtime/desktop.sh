#!/bin/bash
# stdout is the RFB session. The private Unix socket has no host/LAN listener.
set -eu
python3 /usr/local/bin/guard_state.py
umask 077
export DISPLAY=:95
export XDG_RUNTIME_DIR
XDG_RUNTIME_DIR=$(mktemp -d /tmp/locklane-display.XXXXXX)
export XAUTHORITY="$XDG_RUNTIME_DIR/Xauthority"
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" . "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
socket="$XDG_RUNTIME_DIR/rfb"
watch_pid=
bridge_pid=
desktop_pid=
Xtigervnc "$DISPLAY" -noreset -geometry 1440x900 -depth 24 -SecurityTypes None -rfbport -1 \
    -rfbunixpath "$socket" -rfbunixmode 0600 -nolisten tcp -auth "$XAUTHORITY" \
    -AcceptCutText=0 -SendCutText=0 >&2 &
display_pid=$!
cleanup() {
    [ -z "$watch_pid" ] || kill "$watch_pid" 2>/dev/null || true
    [ -z "$bridge_pid" ] || kill "$bridge_pid" 2>/dev/null || true
    [ -z "$desktop_pid" ] || kill "$desktop_pid" 2>/dev/null || true
    kill "$display_pid" 2>/dev/null || true
    rm -rf "$XDG_RUNTIME_DIR"
}
trap cleanup EXIT
trap 'exit 1' HUP TERM INT
i=0
until [ -S "$socket" ] && xdpyinfo >/dev/null 2>&1; do
    kill -0 "$display_pid"
    i=$((i + 1)); [ "$i" -lt 100 ] || exit 1
    sleep .1
done
# Both the system browser (OAuth) and the official desktop client live in this namespace.
dbus-run-session -- sh -ec 'openbox >&2 & exec claude-desktop --disable-setuid-sandbox --disable-gpu "claude://code/new?source=desktop_action"' >&2 &
desktop_pid=$!
exec 3<&0
socat STDIO "UNIX-CONNECT:$socket" <&3 &
bridge_pid=$!
python3 /usr/local/bin/guard_state.py --watch &
watch_pid=$!
wait -n "$desktop_pid" "$display_pid" "$watch_pid" "$bridge_pid"
