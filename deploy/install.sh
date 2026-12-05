#!/usr/bin/env bash
set -euo pipefail
[[ $EUID = 0 ]] || { echo 'Запусти под root'; exit 1; }
[[ ! -e /etc/jet-transfer.env ]] || { echo 'Склад уже настроен. Для обновления используй update.sh'; exit 1; }
apt-get update
apt-get install -y ca-certificates curl gnupg git caddy sqlite3 python3 build-essential
install -d /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
echo 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main' >/etc/apt/sources.list.d/nodesource.list
apt-get update
apt-get install -y nodejs
[[ $(node -p 'process.versions.node.split(".")[0]') = 20 ]]
root=/opt/jet-transfer
[[ -d $root/.git ]] || git clone https://github.com/daniilgogoi2004-creator/jet-transfer.git "$root"
cd "$root/server"
npm ci --omit=dev
id jettransfer >/dev/null 2>&1 || useradd --system --home /var/lib/jet-transfer --shell /usr/sbin/nologin jettransfer
install -d -o jettransfer -g jettransfer -m 700 /var/lib/jet-transfer
install -d -m 700 /var/backups/jet-transfer
ip=$(curl -4fsS https://api.ipify.org)
export DOMAIN=${DOMAIN:-${ip//./-}.sslip.io}
python3 - <<'PY'
import os,re,subprocess,json
from getpass import getpass
token=getpass('Токен Telegram: ').strip()
bot=getpass('Имя бота без @: ').strip().lstrip('@')
if not re.fullmatch(r'[0-9]+:[A-Za-z0-9_-]+',token) or not re.fullmatch(r'[A-Za-z0-9_]+',bot): raise SystemExit('Проверь настройки Telegram')
users=[[role,name,getpass('Логин ('+name+'): '),getpass('Пароль ('+name+'): ')] for role,name in [('chief','Михаил'),('dev','Даниил')]]
subprocess.run(['runuser','-u','jettransfer','--','node','bootstrap.js'],input=json.dumps(users),text=True,check=True)
with os.fdopen(os.open('/etc/jet-transfer.env',os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),'w') as f:
    f.write('BOT_TOKEN='+token+'\nBOT_NAME='+bot+'\nDOMAIN='+os.environ['DOMAIN']+'\n')
PY
install -m 644 "$root"/deploy/jet-transfer*.service "$root"/deploy/jet-transfer*.timer /etc/systemd/system/
install -d /etc/caddy/conf.d
line='import /etc/caddy/conf.d/*.caddy'
grep -Fxq "$line" /etc/caddy/Caddyfile || echo "$line" >>/etc/caddy/Caddyfile
"$root/deploy/domain.sh"
systemctl daemon-reload
systemctl enable --now jet-transfer jet-transfer-backup.timer caddy
echo "Склад: https://$DOMAIN"
