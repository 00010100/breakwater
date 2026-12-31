-- Сложность соперников и версия физики каждой гонки. Прежние гонки шли против
-- средних соперников на первой версии.
alter table races add column level text not null default 'normal';
alter table races add column sim integer not null default 1;
