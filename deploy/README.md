# Breakwater на сервере

Игра, сервер и база живут на одной машине под [Dokku](https://dokku.com). Код Dokku забирает с GitHub сам, поэтому ключи и секреты в настройках репозитория не нужны.

## Первый запуск

Нужны чистая Ubuntu 22.04, 24.04 или 26.04, вход от root, домен с A-записью на сервер и открытые порты 80 и 443. На сервере:

```bash
wget -O setup.sh https://raw.githubusercontent.com/00010100/breakwater/stage-1-driving/deploy/setup.sh
bash setup.sh game.example.com you@example.com
```

Почта нужна Let's Encrypt, чтобы выдать сертификат. Плагин при этом сам принимает его [условия](https://letsencrypt.org/repository/) от вашего имени.

[Скрипт](setup.sh) ставит Dokku, создаёт приложение `breakwater` и базу `breakwater-db` (PostgreSQL 17), включает автодеплой, собирает игру и получает сертификат. В конце он пишет «Готово» и адрес. Если он остановился, последняя строка говорит почему: поправьте и запустите ту же команду ещё раз, готовое он пропустит.

## Автодеплой

Раз в минуту сервер сравнивает ветку на GitHub с тем, что выложено. Есть новый коммит — собирает и выкладывает.

- Новая версия сначала должна собраться, пройти проверку типов и ответить на `/api/health`. Не вышло — остаётся прежняя, а сервер пробует ещё два раза и ждёт следующего коммита. Тесты сервер не запускает, их гоняйте до пуша.
- Начатая гонка вдвоём доезжает на прежней версии, на это есть пять минут. Комнаты, где ещё не поехали, закрываются: их создают заново.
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
dokku postgres:export breakwater-db > breakwater.dump
dokku postgres:import breakwater-db < breakwater.dump
```

Копии по расписанию скрипт не делает.

## Telegram

Для игры по ссылке бот не нужен: друг заходит гостем. Если понадобится вход через Telegram, токен вводится на сервере и в репозиторий не попадает:

```bash
dokku config:set breakwater TELEGRAM_BOT_TOKEN=...
```

## Что важно знать про устройство

- Процесс игры всегда один, это записано в `app.json`: комнаты живут в его памяти, и второй процесс их бы не увидел.
- Настройки образа лежат в `Dockerfile`: `WEB_DIR` говорит серверу отдавать собранную игру, `TRUST_PROXY` — верить адресу игрока от nginx.
