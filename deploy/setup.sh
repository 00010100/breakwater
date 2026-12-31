#!/usr/bin/env bash
# Breakwater на чистом сервере с Ubuntu: Dokku, PostgreSQL, HTTPS и автодеплой.
#
#   bash setup.sh <домен> <почта для Let's Encrypt>
#
# Запускать от root. Второй запуск ничего не ломает: готовое он пропускает и
# продолжает с того места, где прошлый остановился.
set -euo pipefail

DOKKU_TAG=v0.38.34
APP=breakwater
DB=breakwater-db
REPO=${REPO:-https://github.com/00010100/breakwater.git}
BRANCH=${BRANCH:-stage-1-driving}

DOMAIN=${1:-}
EMAIL=${2:-}

say() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mСтоп: %s\033[0m\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "запусти от root."
[[ $DOMAIN == *.* && $EMAIL == *@*.* ]] || die "нужны домен и почта: bash setup.sh game.example.com you@example.com"

# ─── Dokku ────────────────────────────────────────────────────────────────
if ! command -v dokku >/dev/null; then
  say "Ставлю Dokku $DOKKU_TAG, это 5–10 минут"
  # Свежий сервер в первые минуты обновляется сам и держит apt занятым.
  ! command -v cloud-init >/dev/null || cloud-init status --wait >/dev/null || true
  while pgrep -f apt.systemd.daily >/dev/null; do sleep 3; done
  wget -qO /tmp/dokku-bootstrap.sh "https://dokku.com/install/$DOKKU_TAG/bootstrap.sh"
  DOKKU_TAG=$DOKKU_TAG bash /tmp/dokku-bootstrap.sh
fi

say "Плагины PostgreSQL и Let's Encrypt"
dokku plugin:installed postgres || dokku plugin:install https://github.com/dokku/dokku-postgres.git --name postgres
dokku plugin:installed letsencrypt || dokku plugin:install https://github.com/dokku/dokku-letsencrypt.git --name letsencrypt

# ─── Приложение и база ────────────────────────────────────────────────────
say "Приложение $APP и база $DB"
dokku apps:exists "$APP" >/dev/null 2>&1 || dokku apps:create "$APP"
dokku domains:set "$APP" "$DOMAIN"
# Порт базы наружу не открыт: её видит только игра. Пароль Dokku придумывает сам,
# а вывод спрятан, чтобы пароль не попал в чат вместе с логом.
dokku postgres:exists "$DB" >/dev/null 2>&1 || dokku postgres:create "$DB" --image postgres --image-version 17 >/dev/null
dokku postgres:linked "$DB" "$APP" >/dev/null 2>&1 || dokku postgres:link "$DB" "$APP" --no-restart >/dev/null
# Столько прежний сервер доезжает начатые гонки после выкладки нового, секунды.
dokku checks:set "$APP" wait-to-retire 300

# ─── Автодеплой ───────────────────────────────────────────────────────────
say "Автодеплой: сервер раз в минуту смотрит на ветку $BRANCH"
cat > /usr/local/bin/$APP-deploy <<SCRIPT
#!/usr/bin/env bash
# Ветка на GitHub ушла вперёд: собрать и выложить. Записан deploy/setup.sh.
set -euo pipefail
state=/var/lib/$APP-deploy
commit=\$(git ls-remote $REPO refs/heads/$BRANCH | cut -f1)
[[ -n \$commit ]] || { echo "Ветки $BRANCH нет в $REPO"; exit 1; }
# В файле последний коммит и слово ok, а если он не собрался, число попыток.
read -r last result 2>/dev/null < "\$state" || { last=; result=0; }
[[ \$last == "\$commit" ]] || result=0
[[ \$result != ok && \$result -lt 3 ]] || exit 0
echo "\$commit \$((result + 1))" > "\$state"
echo "Выкладываю \${commit:0:7}, попытка \$((result + 1)) из 3"
/usr/local/bin/$APP-backup deploy || echo "Копия не получилась: версия, которая меняет базу, не запустится"
dokku git:sync --build $APP $REPO "\$commit"
echo "\$commit ok" > "\$state"
echo "Готово: \${commit:0:7}"
SCRIPT
chmod +x /usr/local/bin/$APP-deploy

cat > /etc/systemd/system/$APP-deploy.service <<UNIT
[Unit]
Description=Выложить новую версию $APP
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/$APP-deploy
UNIT
cat > /etc/systemd/system/$APP-deploy.timer <<UNIT
[Unit]
Description=Каждую минуту проверять ветку $BRANCH

[Timer]
OnBootSec=1min
OnUnitInactiveSec=1min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload

# ─── Копии базы ───────────────────────────────────────────────────────────
raw=${REPO%.git}
raw=${raw/github.com/raw.githubusercontent.com}/$BRANCH/deploy/backup.sh
wget -qO /tmp/$APP-backup.sh "$raw" || die "не скачался $raw"
bash /tmp/$APP-backup.sh

say "Первая сборка, это несколько минут"
systemctl stop $APP-deploy.timer 2>/dev/null || true
# Повторный запуск скрипта даёт коммиту, который не собрался, новые попытки.
grep -qs ' ok$' /var/lib/$APP-deploy || rm -f /var/lib/$APP-deploy
$APP-deploy || die "игра не собралась или не запустилась. Причина выше, ещё подробнее: dokku logs $APP --num 100"
systemctl enable --now $APP-deploy.timer

# ─── HTTPS ────────────────────────────────────────────────────────────────
say "HTTPS для $DOMAIN"
here=$(hostname -I)
points=$(getent ahostsv4 "$DOMAIN" | awk 'NR == 1 { print $1 }') || true
[[ -n $points ]] || die "домен $DOMAIN пока никуда не ведёт. Добавь ему A-запись на ${here%% *} и запусти скрипт ещё раз."
[[ $points == 127.* || " $here " == *" $points "* ]] ||
  die "домен $DOMAIN ведёт на $points, а этот сервер ${here%% *}. Поправь A-запись (в Cloudflare выключи прокси, облако серое) и запусти скрипт ещё раз."
dokku letsencrypt:set "$APP" email "$EMAIL"
dokku letsencrypt:enable "$APP" ||
  die "сертификат не выдан. Проверь, что в Hetzner Firewall открыты порты 80 и 443, и запусти скрипт ещё раз."
dokku letsencrypt:cron-job --add

curl -fsS --retry 5 --retry-delay 2 --retry-all-errors "https://$DOMAIN/api/health" >/dev/null || die "https://$DOMAIN не отвечает. Смотри: dokku logs $APP --num 100"
say "Готово: https://$DOMAIN"
