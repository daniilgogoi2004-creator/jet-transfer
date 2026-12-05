#!/usr/bin/env bash
set -euo pipefail
domain=$(sed -n 's/^DOMAIN=//p' /etc/jet-transfer.env)
[[ $domain =~ ^[a-zA-Z0-9.-]+$ ]]
printf '%s {\n reverse_proxy 127.0.0.1:3000\n}\n' "$domain" >/etc/caddy/conf.d/jet-transfer.caddy
caddy validate --config /etc/caddy/Caddyfile
systemctl reload-or-restart caddy
