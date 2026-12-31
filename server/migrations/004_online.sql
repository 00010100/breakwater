-- Версия 0.5: вход с нескольких устройств, история гонок, комнаты до четырёх
-- человек, онлайн-кубок и рейтинг. Всё только добавляется: прежний сервер, пока
-- его не сменили, работает с этой же базой. Деньги, гараж и одиночные кубки
-- остаются в profiles, второго счёта денег нет.

-- ─── Кто вошёл ────────────────────────────────────────────────────────────
-- Личность подтверждает провайдер. accounts.telegram_id пока ведём рядом.
create table identities (
  provider text not null,
  subject text not null,
  account_id uuid not null references accounts (id),
  verified_at timestamptz not null default now(),
  primary key (provider, subject)
);
create index on identities (account_id);
insert into identities (provider, subject, account_id, verified_at)
  select 'telegram', telegram_id::text, id, created_at from accounts where telegram_id is not null;

-- Кому видны возможности, которые ещё проверяются.
alter table accounts add column tester boolean not null default false;

-- Открыть свой профиль на втором устройстве без Telegram.
create table device_codes (
  code text primary key,
  account_id uuid not null unique references accounts (id),
  expires_at timestamptz not null
);

-- Начатый вход через Telegram в браузере: живёт до ответа Telegram, не дольше десяти минут.
create table login_attempts (
  state text primary key,
  verifier text not null,
  nonce text not null,
  -- Готово: игра меняет одноразовый билет на ключ. Сам ключ в адресе страницы не ходит.
  ticket text unique,
  account_id uuid references accounts (id),
  expires_at timestamptz not null
);

-- Повтор того же действия после потерянного ответа ничего не меняет.
create table operations (
  account_id uuid not null references accounts (id),
  id text not null,
  created_at timestamptz not null default now(),
  primary key (account_id, id)
);

-- Прогресс из браузера, который сервер не проверял. Ни наград, ни рейтинга он не даёт.
create table archives (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts (id),
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index on archives (account_id, created_at desc);

-- ─── Гонки ────────────────────────────────────────────────────────────────
-- Хозяин есть только у гонки с ботами. В сетевой все участники равны.
alter table races alter column account_id drop not null;
alter table races add column mode text not null default 'race' check (mode in ('race', 'cup', 'room', 'quick', 'room-cup'));
alter table races add column status text not null default 'open' check (status in ('open', 'done', 'aborted'));
alter table races add column reason text;
alter table races add column finished_at timestamptz;
-- Отпечаток дороги: со старой геометрией время не сравнить.
alter table races add column road text;
alter table races add column rated boolean not null default false;
-- Какой кубок: у этапа всегда есть, у обычной гонки нет.
alter table races add column cup text;
update races set mode = 'cup', cup = 'port' where round is not null;
update races set status = 'done', finished_at = started_at + make_interval(secs => coalesce((result->>'finish')::float8, 0)) where result is not null;
create index on races (started_at) where status = 'open' and account_id is null;

create table race_participants (
  race_id uuid not null references races (id),
  slot smallint not null,
  account_id uuid references accounts (id),
  bot text,
  -- Имя, машина и детали на день заезда: потом они могли поменяться.
  name text not null,
  car text not null,
  setup jsonb,
  place smallint not null,
  -- Целые миллисекунды. null — не доехал.
  time_ms integer,
  best_ms integer,
  dnf boolean not null default false,
  -- За этого человека весь этап ехал бот.
  substitute boolean not null default false,
  stats jsonb,
  reward integer not null default 0,
  at timestamptz not null default now(),
  primary key (race_id, slot),
  unique (race_id, account_id)
);
create index on race_participants (account_id, at desc, race_id) where account_id is not null;

create table laps (
  race_id uuid not null,
  slot smallint not null,
  lap_no smallint not null,
  time_ms integer not null,
  valid boolean not null,
  invalid_reason text,
  returns smallint not null default 0,
  primary key (race_id, slot, lap_no),
  foreign key (race_id, slot) references race_participants (race_id, slot)
);

-- Прежние гонки с ботами: место, время и порядок в них уже посчитал сервер.
insert into race_participants (race_id, slot, account_id, bot, name, car, setup, place, time_ms, best_ms, dnf, reward, at)
  select r.id, t.at - 1,
         case when t.team = 'player' then r.account_id end,
         case when t.team <> 'player' then t.team end,
         case when t.team = 'player' then a.name else t.team end,
         case when t.team = 'player' then r.setup->>'car' else '' end,
         case when t.team = 'player' then r.setup end,
         t.at,
         round((r.result->'times'->>(t.at::int - 1))::float8 * 1000),
         case when t.team = 'player' then round((r.result->>'best')::float8 * 1000) end,
         (r.result->'times'->>(t.at::int - 1)) is null,
         case when t.team = 'player' then coalesce((r.result->>'reward')::int, 0) else 0 end,
         r.finished_at
  from races r
  join accounts a on a.id = r.account_id
  cross join lateral jsonb_array_elements_text(r.result->'order') with ordinality as t (team, at)
  where jsonb_typeof(r.result->'order') = 'array' and jsonb_typeof(r.result->'times') = 'array';

create table best_results (
  account_id uuid not null references accounts (id),
  track text not null,
  -- solo — против ботов, online — против людей.
  mode text not null,
  -- Физика и дорога: рекорды разных версий не смешиваются.
  rules text not null,
  time_ms integer not null,
  car text not null,
  race_id uuid not null references races (id),
  at timestamptz not null default now(),
  primary key (account_id, track, mode, rules)
);
create index on best_results (track, rules, time_ms);

-- В сетевой гонке платят каждому участнику, но каждому один раз.
alter table ledger drop constraint ledger_race_id_key;
create unique index ledger_race_once on ledger (race_id, account_id) where race_id is not null;

-- ─── Онлайн-кубок ─────────────────────────────────────────────────────────
create table cup_runs (
  id uuid primary key,
  cup text not null,
  -- Комната, в которой серию начали: по этому же коду её продолжают.
  code text not null,
  rules jsonb not null,
  sim integer not null,
  done smallint not null default 0,
  status text not null default 'open' check (status in ('open', 'done')),
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);

create table cup_entries (
  run_id uuid not null references cup_runs (id),
  seat smallint not null,
  account_id uuid references accounts (id),
  bot text,
  name text not null,
  points integer not null default 0,
  -- Место на каждом этапе. null — за игрока ехал бот.
  places jsonb not null default '[]',
  -- Итог серии.
  place smallint,
  prize text,
  primary key (run_id, seat),
  unique (run_id, account_id)
);
create index on cup_entries (account_id) where account_id is not null;

create table cup_stages (
  run_id uuid not null references cup_runs (id),
  stage_no smallint not null,
  race_id uuid not null unique references races (id),
  primary key (run_id, stage_no)
);

-- ─── Рейтинг ──────────────────────────────────────────────────────────────
create table ratings (
  season integer not null,
  account_id uuid not null references accounts (id),
  rating integer not null default 1000,
  races integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (season, account_id)
);
create index on ratings (season, rating desc);

create table rating_events (
  race_id uuid not null references races (id),
  account_id uuid not null references accounts (id),
  season integer not null,
  change integer not null,
  rating integer not null,
  created_at timestamptz not null default now(),
  primary key (race_id, account_id)
);

-- Что ещё надо сделать после записанной гонки. Событие пишется вместе с ней, поэтому не теряется.
create table outbox (
  id bigint generated always as identity primary key,
  type text not null,
  payload jsonb not null,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index on outbox (id) where done_at is null;
