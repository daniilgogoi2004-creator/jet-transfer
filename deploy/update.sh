#!/usr/bin/env bash
set -euo pipefail
exec 9>/run/lock/jet-transfer-update
flock 9
cd /opt/jet-transfer
git pull --ff-only origin main
cd server
npm ci --omit=dev
systemctl restart jet-transfer
