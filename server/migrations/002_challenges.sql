create table challenges (
  -- Он же в ссылке для друга.
  id text primary key,
  account_id uuid not null references accounts (id),
  track text not null,
  car text not null,
  levels jsonb not null,
  -- Версия дороги, машины и физики: с другой версией время уже не сравнить.
  rules text not null,
  created_at timestamptz not null default now()
);

-- Лучший заезд каждого игрока. Время посчитал сервер, повторив заезд по нажатиям.
create table attempts (
  challenge_id text not null references challenges (id),
  account_id uuid not null references accounts (id),
  time double precision not null,
  best double precision not null,
  splits double precision[] not null,
  ghost bytea not null,
  inputs bytea not null,
  paint text not null,
  tries integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (challenge_id, account_id)
);
create index on attempts (challenge_id, time);
