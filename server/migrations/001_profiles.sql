create table accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  telegram_id bigint unique,
  -- После привязки лишний профиль остаётся в базе, но войти в него нельзя.
  merged_into uuid references accounts (id),
  created_at timestamptz not null default now()
);

create table sessions (
  -- Сам ключ знает только браузер.
  token_hash bytea primary key,
  account_id uuid not null references accounts (id),
  created_at timestamptz not null default now()
);
create index on sessions (account_id);

create table profiles (
  account_id uuid primary key references accounts (id),
  version integer not null default 1,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table races (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts (id),
  track text not null,
  -- Номер гонки кубка. null — обычная гонка.
  round integer,
  seed integer not null,
  setup jsonb not null,
  started_at timestamptz not null default now(),
  -- Итог после проверки. null — гонку не закончили.
  result jsonb
);
create index on races (account_id, started_at);

-- Каждое изменение денег. Одна гонка платит один раз.
create table ledger (
  account_id uuid not null references accounts (id),
  version integer not null,
  reason text not null,
  amount integer not null,
  balance integer not null check (balance >= 0),
  race_id uuid unique references races (id),
  created_at timestamptz not null default now(),
  primary key (account_id, version)
);

create table link_codes (
  code text primary key,
  account_id uuid not null unique references accounts (id),
  expires_at timestamptz not null
);
