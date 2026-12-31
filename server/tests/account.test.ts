import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Profile } from "../../src/app/profile";
import { loadPhysics } from "../../src/game/sim/sim";
import { PRICES } from "../../src/game/content/economy";
import type { Session } from "../../src/online/protocol";
import { memoryStore } from "../../tests/helpers";
import { signInTelegram } from "../accounts";
import { buildApp } from "../app";
import { type Db, migrate } from "../db";
import { featuresFor, readSwitches } from "../features";
import { readRace, readRaces } from "../history";
import { inlineJudge } from "../judge";
import { signInitData } from "../telegram";
import { freshDb, withDb } from "./base";
import { type Device, device, Wire } from "./client";
import { Provider } from "./provider";

const TOKEN = "123456:TEST-throwaway-token";
const telegram = (id: number) => {
  const data = new URLSearchParams({ user: JSON.stringify({ id, first_name: "Оля" }), auth_date: String(Math.floor(Date.now() / 1000)) });
  data.set("hash", signInitData(data, TOKEN));
  return { initData: data.toString(), start: "" };
};

withDb("один профиль на всех устройствах", () => {
  let db: Db;
  let app: FastifyInstance;
  let wire: Wire;
  const provider = new Provider();
  beforeAll(async () => {
    await loadPhysics();
    await provider.start();
    db = await freshDb("account_tests");
    app = buildApp({ db, judge: inlineJudge, botToken: TOKEN, login: { id: provider.id, secret: provider.secret, publicUrl: "", issuer: provider.issuer } });
  });
  afterAll(async () => {
    await app?.close();
    await provider.stop();
    await db?.end();
  });
  beforeEach(() => void (wire = new Wire(app)));

  const gift = (d: Device, credits: number) => db.query("update profiles set version = version + 1, data = jsonb_set(data, '{credits}', to_jsonb($2::int)) where account_id = $1", [d.desk.account!.id, credits]).then(() => d.sync.refresh());

  describe("код для второго устройства", () => {
    it("открывает тот же профиль, срабатывает один раз, а гость остаётся в запасе", async () => {
      const [phone, desktop] = [await device(), await device()];
      const [mine, guest] = [phone.desk.account!.id, desktop.desk.account!.id];
      await gift(phone, 340);
      const { code, seconds } = await phone.api.post<{ code: string; seconds: number }>("devices");
      expect([code.length, seconds]).toEqual([8, 300]);
      const me = await desktop.desk.useCode(`${code.slice(0, 4).toLowerCase()} ${code.slice(4)}`);
      expect(me.account.id).toBe(mine);
      expect(me.profile.data.credits).toBe(340);
      expect(desktop.api.token).not.toBe(phone.api.token);
      expect(desktop.desk.hasGuest).toBe(true);
      await expect(phone.desk.useCode(code)).rejects.toMatchObject({ reason: "not-found" });
      // Страницу открыли заново: профиль тот же. Вышли: вернулся прежний гость, а телефон не заметил.
      expect((await device(null, desktop.store)).desk.account!.id).toBe(mine);
      expect((await desktop.desk.signOut()).account.id).toBe(guest);
      expect(desktop.desk.hasGuest).toBe(false);
      expect((await phone.desk.enter()).account.id).toBe(mine);
    });

    it("просроченный не работает, а подбирать мешает счётчик попыток", async () => {
      const phone = await device();
      const { code } = await phone.api.post<{ code: string }>("devices");
      await db.query("update device_codes set expires_at = now() - interval '1 second'");
      await expect(phone.api.post("session/code", { code })).rejects.toMatchObject({ reason: "not-found" });
      const tries = await Promise.all(Array.from({ length: 12 }, () => phone.api.post("session/code", { code: "AAAA2222" }).catch((e) => e.reason)));
      expect(tries).toContain("busy");
    });
  });

  describe("вход через Telegram в браузере", () => {
    /** Весь путь браузера: уйти на страницу входа, согласиться, вернуться. */
    const login = async (change: (back: URL) => void = () => undefined, cookie?: string) => {
      const out = await app.inject({ method: "GET", url: "/api/auth/telegram", headers: { host: "game.test" } });
      expect(out.statusCode).toBe(302);
      const set = String(out.headers["set-cookie"]);
      expect(set).toContain("HttpOnly");
      expect(set).toContain("SameSite=Lax");
      const jar = cookie ?? set.split(";")[0];
      const back = new URL(provider.approve(String(out.headers.location)));
      expect(back.origin + back.pathname).toBe("http://game.test/api/auth/telegram/callback");
      change(back);
      const done = await app.inject({ method: "GET", url: back.pathname + back.search, headers: { host: "game.test", cookie: jar } });
      expect(done.statusCode).toBe(302);
      const ticket = new URL(String(done.headers.location), "http://game.test").searchParams.get("login")!;
      return { jar, ticket, back };
    };
    const redeem = (ticket: string, cookie: string) => app.inject({ method: "POST", url: "/api/session/ticket", headers: { cookie }, payload: { ticket } });

    it("тот же номер, что в Mini App, открывает тот же профиль", async () => {
      const phone = await device(telegram(9001));
      const { jar, ticket } = await login();
      const session = (await redeem(ticket, jar)).json<Session>();
      expect(session.account.id).toBe(phone.desk.account!.id);
      // Билет одноразовый, и без cookie браузера он бесполезен.
      expect((await redeem(ticket, jar)).statusCode).toBe(404);
      const second = await login();
      expect((await redeem(second.ticket, "")).statusCode).toBe(404);
      expect((await redeem(second.ticket, "bw_login=xxxxxxxxxxxxxxxxxxxxxxxx")).statusCode).toBe(404);
      const { rows } = await db.query("select provider, subject from identities where account_id = $1 order by provider", [phone.desk.account!.id]);
      expect(rows).toEqual([{ provider: "telegram", subject: "9001" }, { provider: "telegram-login", subject: "tg-sub-1" }]);
    });

    it("тёзка с другим номером получает другой профиль", async () => {
      provider.user = { sub: "tg-sub-2", id: 9002, name: "Оля" };
      const { jar, ticket } = await login();
      const other = (await redeem(ticket, jar)).json<Session>();
      expect(other.account.name).toBe("Оля");
      expect(other.account.id).not.toBe((await signInTelegram(db, { id: 9001, name: "Оля" })).account.id);
      provider.user = { sub: "tg-sub-1", id: 9001, name: "Оля" };
    });

    it("чужой state, чужой код, повтор и подменённый ответ никого не впускают", async () => {
      const bad = [
        login((back) => back.searchParams.set("state", "x".repeat(43))),
        login((back) => back.searchParams.set("code", "stolen")),
        login(undefined, "bw_login=yyyyyyyyyyyyyyyyyyyyyyyy"),
        login((back) => back.search = "?error=access_denied"),
      ];
      for (const attempt of bad) expect((await attempt).ticket).toBe("failed");
      const spoils: ((c: Record<string, unknown>) => Record<string, unknown>)[] = [
        (c) => ({ ...c, nonce: "other" }),
        (c) => ({ ...c, aud: "999" }),
        (c) => ({ ...c, iss: "https://evil.test" }),
        (c) => ({ ...c, exp: 1000 }),
        ({ id: _, ...c }) => c,
        (c) => ({ ...c, id: "9001; drop" }),
      ];
      for (const spoil of spoils) {
        provider.spoil = spoil;
        expect((await login()).ticket).toBe("failed");
      }
      provider.spoil = (c) => c;
      const { jar, back } = await login();
      const again = await app.inject({ method: "GET", url: back.pathname + back.search, headers: { host: "game.test", cookie: jar } });
      expect(again.headers.location).toBe("/?login=failed");
    });

    it("без настроек входа его нет, и игра об этом знает", async () => {
      const off = buildApp({ db, judge: inlineJudge, botToken: "" });
      expect((await off.inject("/api/health")).json()).toMatchObject({ login: false, profile: true });
      expect((await off.inject("/api/auth/telegram")).statusCode).toBe(404);
      expect((await app.inject("/api/health")).json()).toMatchObject({ login: true });
    });
  });

  it("покупка с потерянным ответом оплачена один раз, журнал сходится с балансом", async () => {
    const d = await device();
    await gift(d, PRICES.second + 10);
    wire.loseReplies = 1;
    expect(d.sync.act({ type: "upgradePart", part: "engine" })).toBe(true);
    await expect.poll(() => d.sync.state).toBe("saved");
    expect(d.errors.filter(Boolean)).toEqual([]);
    expect(d.sync.profile.data.credits).toBe(10);
    expect(d.sync.profile.levels().engine).toBe(2);
    const { rows } = await db.query("select amount, balance from ledger where account_id = $1", [d.desk.account!.id]);
    expect(rows).toEqual([{ amount: -PRICES.second, balance: 10 }]);
  });

  it("без связи покупки нет и деньги целы, а выбор трассы ждёт и потом доходит", async () => {
    const d = await device();
    await gift(d, 500);
    wire.down = true;
    d.sync.act({ type: "chooseTrack", track: "quarry" });
    d.sync.act({ type: "upgradePart", part: "engine" });
    await expect.poll(() => d.sync.cutOff).toBe(true);
    await expect.poll(() => d.sync.profile.data.credits).toBe(500);
    expect(d.sync.profile.data.track).toBe("quarry");
    expect(d.sync.state).toBe("waiting");
    wire.down = false;
    await d.sync.refresh();
    await expect.poll(() => d.sync.state).toBe("saved");
    expect((await device(null, d.store)).sync.profile.data).toMatchObject({ track: "quarry", credits: 500 });
  });

  it("локальный прогресс уходит в архив: ни денег, ни гонок от него не прибавляется", async () => {
    const d = await device();
    const local = new Profile(memoryStore());
    Object.assign(local.data, { credits: 5000, races: 40, best: { quarry: 41.5 } });
    const list = await d.api.post<object[]>("me/archives", { data: local.data });
    expect(list).toMatchObject([{ credits: 5000, races: 40, best: { quarry: 41.5 } }]);
    // Тот же прогресс второй раз не копится.
    expect(await d.api.post<object[]>("me/archives", { data: local.data })).toHaveLength(1);
    for (let i = 0; i < 4; i++) await d.api.post("me/archives", { data: { ...local.data, races: 41 + i } });
    await expect(d.api.post("me/archives", { data: { ...local.data, races: 99 } })).rejects.toMatchObject({ reason: "refused" });
    await d.sync.refresh();
    expect(d.sync.profile.data).toMatchObject({ credits: 0, races: 0, best: {} });
    expect((await (await device()).api.get<object[]>("me/archives"))).toEqual([]);
  });

  it("привязка Telegram переносит историю, а деньги не складывает", async () => {
    const browser = await device();
    const phone = await device(telegram(9100));
    await gift(browser, 700);
    await gift(phone, 50);
    const add = (d: Device, id: string) =>
      db
        .query("insert into races (id, account_id, track, seed, setup, status) values ($1, $2, 'quarry', 1, '{}', 'done')", [id, d.desk.account!.id])
        .then(() => db.query("insert into race_participants (race_id, slot, account_id, name, car, place) values ($1, 0, $2, 'Оля', 'skat', 1)", [id, d.desk.account!.id]));
    await add(browser, "00000000-0000-4000-8000-0000000000a1");
    await add(phone, "00000000-0000-4000-8000-0000000000a2");
    const { code } = await browser.api.post<{ code: string }>("link");
    await phone.api.post("link/confirm", { code, keep: "telegram" });
    const me = await browser.desk.enter();
    expect(me.profile.data.credits).toBe(50);
    expect((await readRaces(db, me.account.id, {})).rows).toHaveLength(2);
    const { rows } = await db.query("select distinct account_id from identities where subject = '9100'");
    expect(rows).toEqual([{ account_id: me.account.id }]);
  });

  it("переключатели прячут возможность, но не данные", async () => {
    const switches = readSwitches("rooms=testers, quick=off");
    expect(featuresFor(switches, false)).toEqual({ profile: true, rooms: false, quick: false, height: true, horizon: true });
    expect(featuresFor(switches, true)).toMatchObject({ rooms: true, quick: false });
    for (const bad of ["rooms=yes", "nothing=on", "rooms"]) expect(() => readSwitches(bad)).toThrow("FEATURES");
    const quiet = buildApp({ db, judge: inlineJudge, botToken: "", switches: readSwitches("profile=off") });
    new Wire(quiet);
    await expect(device()).rejects.toMatchObject({ reason: "off" });
  });
});

withDb("база версии 0.4", () => {
  it("переезжает без потерь: профили, деньги и прежние гонки на месте", async () => {
    // Чистая схема с миграциями до 0.5 и прогрессом, каким его писал прежний сервер.
    const ready = await freshDb("old_tests");
    const { rows: at } = await ready.query<{ path: string }>("select current_setting('search_path') as path");
    await ready.query(`drop schema ${at[0].path} cascade`);
    await ready.query(`create schema ${at[0].path}`);
    const files = import.meta.glob<string>("../migrations/00[123]_*.sql", { query: "?raw", import: "default", eager: true });
    await ready.query("create table migrations (name text primary key, applied_at timestamptz not null default now())");
    for (const [path, sql] of Object.entries(files).sort()) {
      await ready.query(sql);
      await ready.query("insert into migrations (name) values ($1)", [path.split("/").pop()]);
    }
    const db: Db = ready;
    const { rows } = await db.query<{ id: string }>("insert into accounts (name, telegram_id) values ('Оля', 77), ('Гонщик 123', null) returning id");
    const [olya, guest] = rows.map((r) => r.id);
    const order = ["yakir", "player", "krab", "baklan"];
    const cup = { id: "cup-1", rules: 4, level: "hard", started: 5, names: {}, stages: [{ track: "terminal-07", order, times: [190.1, 191.25, 195, null], car: "skat" }] };
    const old = { version: 1, credits: 370, races: 3, car: "skat", cars: { shershen: { engine: 2, tyres: 1, hull: 1 }, skat: { engine: 1, tyres: 1, hull: 1 } }, cup, cups: [], cupsDone: 0, cupsWon: 0, podiums: 0, best: { "terminal-07": 61.5 } };
    await db.query("insert into profiles (account_id, version, data) values ($1, 9, $3), ($2, 1, '{}')", [olya, guest, old]);
    const result = { place: 2, reward: 120, finish: 191.25, best: 61.5, order, times: [190.1, 191.25, 195, null] };
    await db.query(
      `insert into races (id, account_id, track, round, seed, setup, result, level, sim) values
       ('00000000-0000-4000-8000-0000000000b1', $1, 'terminal-07', 0, 5, '{"car":"skat","levels":{}}', $2, 'hard', 4),
       ('00000000-0000-4000-8000-0000000000b2', $1, 'quarry', null, 6, '{"car":"skat"}', null, 'normal', 4),
       ('00000000-0000-4000-8000-0000000000b3', $1, 'quarry', null, 7, '{"car":"shershen"}', '{"place":1,"reward":150}', 'normal', 1)`,
      [olya, result],
    );
    await db.query("insert into ledger (account_id, version, reason, amount, balance, race_id) values ($1, 9, 'race', 120, 370, '00000000-0000-4000-8000-0000000000b1')", [olya]);

    await migrate(db);
    await migrate(db);
    const { rows: profiles } = await db.query<{ data: unknown; version: number }>("select version, data from profiles where account_id = $1", [olya]);
    expect(profiles[0]).toEqual({ version: 9, data: old });
    // Начатый кубок становится портовой серией.
    const { data } = Profile.of(profiles[0].data);
    expect(data).toMatchObject({ credits: 370, races: 3, car: "skat", pack: "port", runs: { port: { id: "cup-1", cup: "port", level: "hard", stages: [{ order }] } } });
    const history = await readRaces(db, olya, {});
    expect(history.rows).toMatchObject([{ mode: "cup", track: "terminal-07", place: 2, time: 191_250, best: 61_500, reward: 120, car: "skat", stage: { cup: "port", number: 1 }, rating: null }]);
    const race = await readRace(db, olya, history.rows[0].id);
    expect(race.table.map((r) => [r.name, r.time])).toEqual([["Якір", 190_100], ["Оля", 191_250], ["Краб", 195_000], ["Баклан", null]]);
    const { rows: states } = await db.query("select status, mode, cup from races order by id");
    expect(states).toEqual([{ status: "done", mode: "cup", cup: "port" }, { status: "open", mode: "race", cup: null }, { status: "done", mode: "race", cup: null }]);
    expect((await db.query("select provider, subject, account_id from identities")).rows).toEqual([{ provider: "telegram", subject: "77", account_id: olya }]);
    // Прежний сервер ещё минуту работает с новой схемой: его запросы проходят.
    await db.query("insert into races (account_id, track, level, sim, round, seed, setup) values ($1, 'quarry', 'easy', 4, null, 1, '{}')", [guest]);
    await db.query("insert into accounts (name, telegram_id) values ('Новий', 78)");
    expect((await signInTelegram(db, { id: 78, name: "Інше ім'я" })).account.name).toBe("Новий");
    await db.end();
  });
});
