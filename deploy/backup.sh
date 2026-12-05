#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /var/backups/jet-transfer
temp=$(mktemp)
trap 'rm -f "$temp"' EXIT
sqlite3 /var/lib/jet-transfer/data.db ".backup '$temp'"
[[ $(sqlite3 "$temp" 'pragma integrity_check') = ok ]]
install -m 600 "$temp" ".backup.tmp"
mv .backup.tmp "$(date -u +%FT%H%M%SZ).db"
mapfile -t copies < <(find . -maxdepth 1 -name '*.db' -printf '%f\n' | sort -r)
for copy in "${copies[@]:14}"; do rm -- "$copy"; done
