#!/usr/bin/env bash
# Копия базы Breakwater с проверкой: каждый день и перед каждой выкладкой.
#
#   bash backup.sh
#
# Запускать от root на сервере, где уже работает setup.sh. Игру не останавливает
# и базу не меняет, только записывает в неё, что копия есть. Первую копию делает
# сразу. Запускать второй раз не страшно.
set -euo pipefail

APP=breakwater
DB=breakwater-db
KEEP_DAILY=14
KEEP_DEPLOY=10

say() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mСтоп: %s\033[0m\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "запусти от root."
docker inspect "dokku.postgres.$DB" >/dev/null 2>&1 || die "базы $DB здесь нет. Сначала нужен setup.sh."

say "Команда $APP-backup"
cat > /usr/local/bin/$APP-backup <<SCRIPT
#!/usr/bin/env bash
# Копия базы и проверка, что она восстанавливается. Записан deploy/backup.sh.
#   $APP-backup [daily|deploy]
set -euo pipefail
kind=\${1:-daily}
box=dokku.postgres.$DB
check=$APP-restore-check
dir=/var/backups/$APP
named=/var/lib/dokku/services/postgres/$DB/DATABASE_NAME
base=\$(cat "\$named" 2>/dev/null || true)
base=\${base:-$(tr '.-' '__' <<< "$DB")}
SCRIPT
cat >> /usr/local/bin/$APP-backup <<'SCRIPT'

sql() { docker exec -i "$1" psql -U postgres -d "$2" -v ON_ERROR_STOP=1 -qAt; }

# Две копии сразу не делаем: ежедневная и перед выкладкой могут совпасть.
exec 9> "/run/$check.lock"
flock 9

if [[ $(sql "$box" "$base" <<< "select to_regclass('public.accounts') is not null") != t ]]; then
  echo "База ещё пустая, копировать нечего"
  exit 0
fi

mkdir -p "$dir"
chmod 700 "$dir"
work=$(mktemp -d)
clean() {
  rm -r "$work"
  docker rm -f "$check" >/dev/null 2>&1 || true
  docker exec "$box" rm -f /tmp/backup.dump || true
}
trap clean EXIT

# Что должно совпасть: строки каждой таблицы и содержимое профилей и денег.
cat > "$work/facts.sql" <<'SQL'
select relname, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', relname), false, true, '')))[1]::text
from pg_stat_user_tables where schemaname = 'public' order by relname;
select 'профили ' || coalesce(md5(string_agg(account_id::text || version || data::text, ',' order by account_id)), 'нет') from profiles;
select 'деньги ' || coalesce(sum(amount), 0) from ledger;
SQL

# Копия и сверочные числа берутся из одного снимка базы: игра в это время пишет дальше.
{
  echo "begin isolation level repeatable read read only;"
  echo "select pg_export_snapshot() as snap \\gset"
  echo "\\setenv SNAP :snap"
  echo "\\! pg_dump -U postgres -Fc --no-owner --no-acl --snapshot=\"\$SNAP\" -f /tmp/backup.dump -d \"$base\" || echo 'копия не снялась'"
  cat "$work/facts.sql"
  echo "commit;"
} | sql "$box" "$base" > "$work/live"
file=$dir/$kind-$(date -u +%Y%m%d-%H%M%S).dump
# Пока копия не проверена, у неё другое имя: за настоящую её никто не примет.
docker exec "$box" cat /tmp/backup.dump > "$file.part"
chmod 600 "$file.part"

# Восстанавливаем в отдельный временный PostgreSQL той же версии, без сети.
docker rm -f "$check" >/dev/null 2>&1 || true
docker run -d --rm --name "$check" --network none -e POSTGRES_HOST_AUTH_METHOD=trust "$(docker inspect -f '{{.Config.Image}}' "$box")" >/dev/null
for _ in $(seq 60); do
  docker exec "$check" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 1
done
docker exec "$check" createdb -U postgres restored
docker exec -i "$check" pg_restore -U postgres -d restored --no-owner --exit-on-error < "$file.part"
sql "$check" restored < "$work/facts.sql" > "$work/restored"
if ! diff "$work/live" "$work/restored"; then
  echo "Восстановленная копия отличается от базы, выше видно чем. Файл: $file.part" >&2
  exit 1
fi
mv "$file.part" "$file"

# По этой записи новая версия игры понимает, что менять базу уже можно.
sql "$box" "$base" <<SQL
set client_min_messages = warning;
create table if not exists backup_log (taken_at timestamptz primary key default now(), schema text not null, file text not null);
insert into backup_log (schema, file) select coalesce(max(name), ''), '$(basename "$file")' from migrations;
SQL

sql "$check" restored <<'SQL'
select 'Профилей: ' || count(*) || ', кредитов у всех: ' || coalesce(sum((data->>'credits')::bigint), 0)
  || ', машин: ' || coalesce(sum((select count(*) from jsonb_object_keys(data->'cars'))), 0)
  || ', начатых кубков: ' || count(*) filter (where jsonb_typeof(data->'cup') = 'object')
from profiles;
SQL
echo "Копия проверена восстановлением: $file, $(du -h "$file" | cut -f1)"

# Старые копии уходят, у ежедневных и у сделанных перед выкладкой свой счёт.
SCRIPT
cat >> /usr/local/bin/$APP-backup <<SCRIPT
keep=$KEEP_DAILY
[[ \$kind != deploy ]] || keep=$KEEP_DEPLOY
ls -1t "\$dir/\$kind"-*.dump | tail -n +\$((keep + 1)) | xargs -r rm --
SCRIPT
chmod +x /usr/local/bin/$APP-backup

say "Каждый день в 04:10 по часам сервера и перед каждой выкладкой"
cat > /etc/systemd/system/$APP-backup.service <<UNIT
[Unit]
Description=Копия базы $APP
After=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/bin/$APP-backup daily
UNIT
cat > /etc/systemd/system/$APP-backup.timer <<UNIT
[Unit]
Description=Каждый день копировать базу $APP

[Timer]
OnCalendar=*-*-* 04:10
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now $APP-backup.timer

# Скрипт выкладки, который поставил прежний setup.sh, о копиях ещё не знает.
deploy=/usr/local/bin/$APP-deploy
if [[ -f $deploy ]] && ! grep -q "$APP-backup" "$deploy"; then
  sed -i "/^dokku git:sync --build/i /usr/local/bin/$APP-backup deploy || echo 'Копия не получилась: версия, которая меняет базу, не запустится'" "$deploy"
fi

say "Первая копия"
$APP-backup daily

# Версия, которая ждала копию, получает новые попытки: таймер выложит её сам.
state=/var/lib/$APP-deploy
if [[ -f $state ]] && ! grep -q ' ok$' "$state"; then
  rm -f "$state"
  say "Новая версия ждала копию и выложится в течение нескольких минут"
fi
say "Готово. Копии лежат в /var/backups/$APP"
