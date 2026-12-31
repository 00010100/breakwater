import { afterAll, beforeAll, expect, it } from "vitest";
import { type Db, migrate } from "../db";
import { readRace, readRaces } from "../history";
import { readProfile } from "../profiles";
import { emptyDb, withDb } from "./base";

const MIGRATIONS = import.meta.glob<string>("../migrations/*.sql", { query: "?raw", import: "default", eager: true });

// Живая база 0.4: схема и записи такие, какими их оставил прежний сервер.
withDb("обновление живой базы с 0.4 до 0.5", () => {
  let db: Db;
  let me: string;
  let race: string;
  const DATA = { version: 1, credits: 430, races: 7, car: "skat", cars: { shershen: { engine: 2, tyres: 1, hull: 1 }, skat: { engine: 1, tyres: 1, hull: 1 } }, cupsDone: 1, cupsWon: 0, cup: null };

  beforeAll(async () => {
    db = await emptyDb("upgrade_tests");
    await db.query("create table migrations (name text primary key, applied_at timestamptz not null default now())");
    for (const name of ["001_profiles.sql", "002_challenges.sql", "003_levels.sql"]) {
      const sql = Object.entries(MIGRATIONS).find(([path]) => path.endsWith(name))![1];
      await db.query(sql);
      await db.query("insert into migrations (name) values ($1)", [name]);
    }
    me = (await db.query("insert into accounts (name, telegram_id) values ('Оля', 77) returning id")).rows[0].id;
    await db.query("insert into profiles (account_id, version, data) values ($1, 9, $2)", [me, DATA]);
    const setup = { car: "skat", levels: { engine: 1, tyres: 1, hull: 1 }, front: { id: "rocket", level: 1, alt: false }, rear: { id: "oil", level: 1, alt: false } };
    const add = (round: number | null, result: object | null, ago: string) =>
      db.query("insert into races (account_id, track, round, seed, setup, level, sim, started_at, result) values ($1, 'terminal-07', $2, 5, $3, 'hard', 4, now() - $4::interval, $5) returning id", [me, round, setup, ago, result]);
    const result = { place: 2, reward: 120, finish: 101.25, best: 32.4, order: ["krab", "player", "baklan", "yakir"], times: [100.5, 101.25, 103, null] };
    race = (await add(null, result, "2 hours")).rows[0].id;
    // Этап кубка, с которого ушли, и гонка, которую не закончили.
    await add(1, { place: 4, reward: 0, finish: null, best: null, order: ["krab", "yakir", "baklan", "player"], times: [99, 100, 101, null] }, "1 hour");
    await add(null, null, "1 minute");
    await db.query("insert into ledger (account_id, version, reason, amount, balance, race_id) values ($1, 9, 'race', 120, 430, $2)", [me, race]);
    await migrate(db);
  });
  afterAll(() => db?.end());

  it("профиль, деньги и машины на месте", async () => {
    expect(await readProfile(db, me)).toMatchObject({ version: 9, data: { credits: 430, races: 7, car: "skat", cars: DATA.cars } });
    expect((await db.query("select provider, subject from identities where account_id = $1", [me])).rows).toEqual([{ provider: "telegram", subject: "77" }]);
    expect((await db.query("select sum(amount)::int as paid from ledger")).rows[0].paid).toBe(120);
  });

  it("прежние гонки попали в историю, незаконченная осталась открытой", async () => {
    const { rows } = await readRaces(db, me, {});
    expect(rows).toMatchObject([
      { mode: "cup", place: 4, dnf: true, time: null, reward: 0 },
      { id: race, mode: "race", place: 2, dnf: false, time: 101250, reward: 120 },
    ]);
    const { table } = await readRace(db, me, race);
    expect(table.map((r) => [r.place, r.me, r.time])).toEqual([[1, false, 100500], [2, true, 101250], [3, false, 103000], [4, false, null]]);
    expect((await db.query("select status, count(*)::int as n from races group by 1 order by 1")).rows).toEqual([{ status: "done", n: 2 }, { status: "open", n: 1 }]);
  });

  it("второй запуск ничего не меняет, а прежний сервер ещё может дописать гонку", async () => {
    await migrate(db);
    const old = await db.query("insert into races (account_id, track, round, seed, setup, level, sim) values ($1, 'quarry', null, 6, '{}', 'easy', 4) returning id", [me]);
    await db.query("update races set result = '{\"place\":1}' where id = $1", [old.rows[0].id]);
    await db.query("insert into ledger (account_id, version, reason, amount, balance, race_id) values ($1, 10, 'race', 150, 580, $2)", [me, old.rows[0].id]);
    await expect(db.query("insert into ledger (account_id, version, reason, amount, balance, race_id) values ($1, 11, 'race', 150, 730, $2)", [me, old.rows[0].id])).rejects.toThrow();
  });
});
