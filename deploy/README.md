# Breakwater на сервере

Игра, сервер и база живут на одной машине под [Dokku](https://dokku.com). Код Dokku забирает с GitHub сам, поэтому ключи и секреты в настройках репозитория не нужны.

## Первый запуск

Нужны чистая Ubuntu 22.04, 24.04 или 26.04, вход от root, домен с A-записью на сервер и открытые порты 80 и 443. На сервере:

```bash
wget -O setup.sh https://raw.githubusercontent.com/00010100/breakwater/stage-1-driving/deploy/setup.sh
bash setup.sh game.example.com you@example.com
```

Почта нужна Let's Encrypt, чтобы выдать сертификат. Плагин при этом сам принимает его [условия](https://letsencrypt.org/repository/) от вашего имени.

[Скрипт](setup.sh) ставит Dokku, создаёт приложение `breakwater` и базу `breakwater-db` (PostgreSQL 17), включает автодеплой и копии базы, собирает игру и получает сертификат. В конце он пишет «Готово» и адрес. Если он остановился, последняя строка говорит почему: поправьте и запустите ту же команду ещё раз, готовое он пропустит.

## Автодеплой

Раз в минуту сервер сравнивает ветку на GitHub с тем, что выложено. Есть новый коммит — собирает и выкладывает.

- Новая версия сначала должна собраться, пройти проверку типов и ответить на `/api/health`. Не вышло — остаётся прежняя, а сервер пробует ещё два раза и ждёт следующего коммита. Тесты сервер не запускает, их гоняйте до пуша.
- Начатая гонка доезжает на прежней версии, на это есть пять минут. Комнаты, где ещё не поехали, закрываются: их создают заново. Кубок в комнате продолжается по прежнему коду.
- Другая ветка: `BRANCH=main bash setup.sh game.example.com you@example.com`.
- Репозиторий стал закрытым: `dokku git:auth github.com <логин> <токен>` для Dokku и то же самое в `/root/.netrc` для проверки ветки. Токену хватит права читать этот репозиторий.

## Что где смотреть

```bash
dokku logs breakwater --tail                  # сервер игры
journalctl -u breakwater-deploy -n 200        # сборка и выкладка
systemctl list-timers breakwater-deploy       # когда следующая проверка ветки
dokku ps:report breakwater                    # запущена ли игра
dokku nginx:error-logs breakwater             # nginx
dokku postgres:logs breakwater-db             # база
```

```bash
dokku ps:rebuild breakwater                   # собрать ту же версию заново
dokku ps:restart breakwater                   # перезапустить
dokku letsencrypt:enable breakwater           # выдать сертификат, если с первого раза не вышло
```

## База

Наружу она не открыта, адрес и пароль лежат в `DATABASE_URL` приложения. Таблицы сервер создаёт сам при запуске.

```bash
dokku postgres:connect breakwater-db          # psql
```

### Копии

[backup.sh](backup.sh) ставит копирование: каждый день в 04:10 и перед каждой выкладкой. Новый сервер получает его вместе с `setup.sh`, на уже работающем запустите от root один раз:

```bash
wget -O backup.sh https://raw.githubusercontent.com/00010100/breakwater/stage-1-driving/deploy/backup.sh
bash backup.sh
```

Игру он не останавливает. Каждая копия сразу восстанавливается во временный отдельный PostgreSQL без сети и сравнивается с базой: число строк в каждой таблице, содержимое профилей, сумма денег. Не сошлось — копия не засчитана. Хранятся 14 ежедневных и 10 сделанных перед выкладкой, в `/var/backups/breakwater`. Это тот же диск, поэтому время от времени забирайте свежую копию к себе.

```bash
breakwater-backup                             # сделать копию сейчас
ls -lh /var/backups/breakwater                # какие есть
journalctl -u breakwater-backup -n 50         # как прошла последняя
```

**Обновление схемы.** Версия игры, которая меняет таблицы, не запустится, если за последние 36 часов нет проверенной копии: сервер останется на прежней версии, а в `dokku logs breakwater` будет сказано почему. После `bash backup.sh` таймер выложит её сам.

**Вернуть базу из копии.** Всё, что записано после копии, пропадёт, поэтому сначала снимите свежую.

```bash
dokku ps:stop breakwater
dokku postgres:import breakwater-db < /var/backups/breakwater/<файл>.dump
dokku ps:start breakwater
```

## Telegram

Для игры по ссылке бот не нужен: друг заходит гостем, а телефон с компьютером связывает код из «Профілю». Telegram нужен, чтобы один и тот же профиль открывался в Mini App и в браузере. Ключи вводятся на сервере и в репозиторий не попадают.

1. В [@BotFather](https://t.me/BotFather) создайте бота и задайте адрес игры его Mini App.
2. Там же откройте бота, раздел Login Widget, и добавьте в Allowed URLs два адреса: `https://game.example.com` и `https://game.example.com/api/auth/telegram/callback`. Ниже появятся Client ID и Client Secret.
3. На сервере введите все три значения. В истории команд они не остаются, а вывод Dokku спрятан, потому что он печатает значения:

```bash
read -rsp "Токен бота: " BOT; echo; read -rp "Client ID: " ID; read -rsp "Client Secret: " SECRET; echo
dokku config:set breakwater TELEGRAM_BOT_TOKEN="$BOT" TELEGRAM_LOGIN_ID="$ID" TELEGRAM_LOGIN_SECRET="$SECRET" > /dev/null
unset BOT ID SECRET
```

Игра перезапустится, и в «Профілі» появится «Увійти через Telegram». Что вход включён, видно в `dokku logs breakwater`.

## Части версии порознь

`profile`, `rooms`, `quick`, `height` и `horizon` включаются отдельно: серверный профиль, комнаты, быстрая игра, трассы с высотой и второй кубок. Каждая бывает `on`, `testers` или `off`, не названная включена. Выключенное прячется, данные остаются.

```bash
dokku config:set breakwater FEATURES="quick=off,horizon=testers"
dokku config:unset breakwater FEATURES        # снова всё включено
```

Тестером профиль делает запись в базе. Имена повторяются, поэтому сначала найдите свой: `select id, name, created_at from accounts order by created_at desc limit 20;`, потом `update accounts set tester = true where id = '...';`.

## Сколько комнат тянет сервер

```bash
dokku run breakwater node dist-server/load.js
```

Полторы минуты сервер ведёт настоящие комнаты с записанными нажатиями и печатает таблицу. База и игроки не участвуют, но процессор замер делит с живыми гонками, поэтому запускайте, когда никто не едет. Во время гонок сервер сам раз в минуту пишет в журнал, насколько опаздывает такт: больше 16 мс значит, что он не успевает. Замеры и предел — в [docs/online-0.5.md](../docs/online-0.5.md).

## Что важно знать про устройство

- Процесс игры всегда один, это записано в `app.json`: комнаты живут в его памяти, и второй процесс их бы не увидел.
- Настройки образа лежат в `Dockerfile`: `WEB_DIR` говорит серверу отдавать собранную игру, `TRUST_PROXY` — верить адресу игрока от nginx.
