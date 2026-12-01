#!/bin/bash
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
ctl=/Applications/Santa.app/Contents/MacOS/santactl
rules=(Q6L2SF6YDW:com.anthropic.claudefordesktop Q6L2SF6YDW:com.anthropic.claudefordesktop.helper)
ledger='/Library/Application Support/Locklane Managed/owned-santa-rules'
die() { echo "$*" >&2; exit 1; }
[[ -x "$ctl" ]] || die 'Требуется установка Santa.'
mode=${1:-check}
case "$mode" in check|install|remove) ;; *) exit 2 ;; esac
base='/Library/Application Support/Locklane Managed'
label=content.leo.locklane.managed.guard
job="/Library/LaunchDaemons/$label.plist"
stamp="$base/host-guard.status"
if [[ "$mode" = check && $EUID != 0 ]]; then
    # Santa's rule --check requires root. launchd performs that read on the
    # machine and publishes only a short-lived, boot-specific receipt.
    [[ -f "$stamp" && ! -L "$stamp" && $(/usr/bin/stat -f '%u:%OLp' "$stamp") = 0:644 ]] || die 'Системная проверка ещё не подтверждена. Запусти Install.command.'
    read -r boot checked < "$stamp" || die 'Системная блокировка не подтверждена.'
    [[ "$boot" = "$(/usr/sbin/sysctl -n kern.bootsessionuuid)" && "$checked" =~ ^[0-9]+$ ]] || die 'Нужна новая проверка после перезагрузки.'
    age=$(( $(/bin/date +%s) - checked ))
    (( age >= 0 && age < 45 )) || die 'Подтверждение системной защиты устарело.'
    /usr/bin/systemextensionsctl list | /usr/bin/grep -E 'com\.northpolesec\.santa\.daemon .*\[activated enabled\]' >/dev/null || die 'Расширение Santa выключено.'
    if /usr/bin/pgrep -x Claude >/dev/null || /usr/bin/pgrep -x 'Claude Helper.*' >/dev/null; then die 'Сохрани работу и закрой обычный Claude Desktop.'; fi
    echo 'Системная блокировка Claude Desktop подтверждена.'
    exit 0
fi
if [[ "$mode" != check ]]; then [[ $EUID = 0 ]] || die 'Нужны права администратора.'; fi
if [[ "$mode" = remove ]]; then
    /bin/launchctl bootout "system/$label" 2>/dev/null || true
    rm -f "$job" "$stamp" "$base/guard-check.sh"
    [[ -f "$ledger" ]] || exit 0
    while IFS= read -r id; do
        case "$id" in "${rules[0]}"|"${rules[1]}") ;; *) die 'Повреждён список правил';; esac
        state=$("$ctl" rule --check --signingid --identifier "$id")
        if [[ "$state" = 'Blocked (SigningID)' ]]; then "$ctl" rule --remove --signingid --identifier "$id"; fi
    done < "$ledger"
    rm -f "$ledger"
    exit 0
fi
/usr/bin/systemextensionsctl list | /usr/bin/grep -E 'com\.northpolesec\.santa\.daemon .*\[activated enabled\]' >/dev/null || die 'Разреши системное расширение Santa в настройках macOS, затем повтори установку.'
for id in "${rules[@]}"; do
    state=$("$ctl" rule --check --signingid --identifier "$id")
    [[ "$state" = 'Blocked (SigningID)' ]] && continue
    [[ "$mode" = install && "$state" = 'No matching rule exists' ]] || die 'Системное правило блокировки Claude отсутствует или управляется другой политикой.'
    /usr/bin/install -d -m 755 "$(dirname "$ledger")"
    touch "$ledger"; chmod 600 "$ledger"
    echo "$id" >> "$ledger"
    "$ctl" rule --block --signingid --identifier "$id"
    [[ $("$ctl" rule --check --signingid --identifier "$id") = 'Blocked (SigningID)' ]] || die 'Santa не подтвердила правило.'
done
# A higher-priority per-binary allow rule overrides a signing-ID block.
for path in /Applications/Claude.app "$HOME/Applications/Claude.app"; do
    if [[ -d "$path" ]]; then
        [[ $("$ctl" fileinfo --key Rule "$path") = 'Blocked (SigningID)' ]] || die 'Действующая политика разрешает установленную копию Claude.'
    fi
done
if /usr/bin/pgrep -x Claude >/dev/null || /usr/bin/pgrep -x 'Claude Helper.*' >/dev/null; then
    die 'Сохрани работу и закрой обычный Claude Desktop вместе с его фоновыми процессами.'
fi
/usr/bin/install -d -m 755 -o root -g wheel "$base"
if [[ "$mode" = install ]]; then
    /usr/bin/install -m 755 -o root -g wheel "$0" "$base/guard-check.sh"
    cat > "$base/guard.plist.tmp" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$base/guard-check.sh</string><string>check</string></array>
<key>RunAtLoad</key><true/><key>StartInterval</key><integer>15</integer>
</dict></plist>
PLIST
    /usr/bin/plutil -lint "$base/guard.plist.tmp" >/dev/null
    /usr/bin/install -m 644 -o root -g wheel "$base/guard.plist.tmp" "$job"
    rm -f "$base/guard.plist.tmp"
    /bin/launchctl print "system/$label" >/dev/null 2>&1 || /bin/launchctl bootstrap system "$job"
fi
tmp=$(/usr/bin/mktemp "$base/.receipt.XXXXXX")
printf '%s %s\n' "$(/usr/sbin/sysctl -n kern.bootsessionuuid)" "$(/bin/date +%s)" > "$tmp"
chmod 644 "$tmp"; mv -f "$tmp" "$stamp"
echo 'Системная блокировка Claude Desktop подтверждена.'
