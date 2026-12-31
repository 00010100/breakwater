import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadPhysics } from "../../src/game/sim/sim";
import { createCommands } from "../../src/game/sim/types";
import { type Door, type FromPlayer, type FromServer, PROTOCOL, type RoomRules, type RoomView } from "../../src/online/room";
import { SIM_VERSION } from "../../src/online/rules";
import { packInputs, readHead, StateReader } from "../../src/online/wire";
import { TRACK_KITS } from "../../tests/helpers";
import { buildApp } from "../app";
import type { Db } from "../db";
import { readSwitches } from "../features";
import { inlineJudge } from "../judge";
import { freshDb, withDb } from "./base";
import { LOOK } from "./lineup";

beforeAll(loadPhysics);
const RULES: RoomRules = { track: TRACK_KITS[0].id, cup: null, bots: true, level: "normal", own: false };

withDb("сокет живых гонок", () => {
  let db: Db;
  let app: FastifyInstance;
  let port: number;
  const listen = async (options: Partial<Parameters<typeof buildApp>[0]> = {}) => {
    const one = buildApp({ db, judge: inlineJudge, botToken: "", ...options });
    await one.listen({ host: "127.0.0.1", port: 0 });
    return one;
  };
  const portOf = (one: FastifyInstance) => (one.server.address() as AddressInfo).port;
  beforeAll(async () => {
    db = await freshDb("socket_tests");
    app = await listen();
    port = portOf(app);
  });
  afterAll(async () => {
    await app?.close();
    await db?.end();
  });

  const token = async (): Promise<string> => (await app.inject({ method: "POST", url: "/api/session/guest" })).json().token;
  const hello = (t: string, door: Door, extra: object = {}): FromPlayer => ({ t: "hello", token: t, sim: SIM_VERSION, proto: PROTOCOL, tab: t.slice(0, 20), door, look: LOOK, ...extra });
  const create = (rules: Partial<RoomRules> = {}): Door => ({ to: "new", rules: { ...RULES, ...rules } });

  /** Соединение игры: письма складываются, их можно дождаться. */
  const dial = async (at = port, options: ConstructorParameters<typeof WebSocket>[2] = {}) => {
    const ws = new WebSocket(`ws://127.0.0.1:${at}/ws`, options);
    ws.binaryType = "nodebuffer";
    const said: FromServer[] = [];
    const shots: Buffer[] = [];
    let closed = false;
    ws.on("message", (data, binary) => (binary ? shots.push(data as Buffer) : said.push(JSON.parse(String(data)) as FromServer)));
    ws.on("close", () => (closed = true));
    await new Promise((done, fail) => ws.once("open", done).once("error", fail));
    ws.on("error", () => undefined);
    const until = async <T>(what: () => T | undefined | false): Promise<T> => {
      for (let i = 0; i < 400; i++) {
        const got = what();
        if (got) return got;
        await new Promise((done) => setTimeout(done, 10));
      }
      throw new Error(`Не дождались. Сказано: ${JSON.stringify(said.at(-1))}`);
    };
    return {
      ws, said, shots, until,
      say: (m: FromPlayer) => ws.send(JSON.stringify(m)),
      closed: () => until(() => closed),
      room: (fits: (r: RoomView) => boolean = () => true) => until(() => said.findLast((m) => m.t === "room" && fits(m)) as RoomView | undefined),
      no: () => until(() => said.find((m) => m.t === "no")),
    };
  };

  it("чужих и мусор не пускает", async () => {
    const good = await token();
    const cases: [string | Buffer, string | null][] = [
      ["не json", "bad-request"],
      ["null", "bad-request"],
      ['{"t":"hello"}', "bad-request"],
      ['{"t":"ready","ready":true}', "bad-request"],
      [JSON.stringify(hello("x".repeat(40), create())), "unauthorized"],
      [JSON.stringify(hello(good, create(), { sim: SIM_VERSION + 1 })), "old-rules"],
      [JSON.stringify(hello(good, create(), { proto: PROTOCOL - 1 })), "old-rules"],
      // Так здоровалась версия 0.4: ей предложат обновить страницу.
      [JSON.stringify({ t: "hello", token: good, sim: SIM_VERSION, room: null, key: null, track: RULES.track, level: "normal", car: LOOK }), "old-rules"],
      [JSON.stringify(hello(good, { to: "code", code: "NOSUCH" })), "not-found"],
      [JSON.stringify(hello(good, { to: "series", id: "00000000-0000-4000-8000-000000000001" })), "not-found"],
      [JSON.stringify(hello(good, create({ level: "nightmare" as "hard" }))), "bad-request"],
      [JSON.stringify(hello(good, create({ track: "moon" }))), "bad-request"],
      [JSON.stringify(hello(good, create({ cup: "moon" as "port" }))), "bad-request"],
      [JSON.stringify(hello(good, create(), { look: { ...LOOK, front: "oil" } })), "bad-request"],
      [JSON.stringify(hello(good, create(), { look: { ...LOOK, car: "tank" } })), "bad-request"],
      [JSON.stringify(hello(good, create(), { tab: "" })), "bad-request"],
      // Слишком длинное письмо рвёт соединение без разговоров.
      ["x".repeat(5000), null],
    ];
    await Promise.all(
      cases.map(async ([text, reason]) => {
        const c = await dial();
        c.ws.send(text);
        await c.closed();
        expect(c.said.at(-1) ?? null, String(text).slice(0, 90)).toEqual(reason && { t: "no", reason });
      }),
    );
    const wrong = new WebSocket(`ws://127.0.0.1:${port}/other`);
    await expect(new Promise((done, fail) => wrong.once("open", done).once("error", fail))).rejects.toThrow();
  });

  it("со страницы другого сайта соединиться нельзя", async () => {
    const own = await dial(port, { headers: { origin: `http://127.0.0.1:${port}` } });
    own.ws.terminate();
    for (const origin of ["https://evil.test", "null", "http://127.0.0.1:1"]) await expect(dial(port, { headers: { origin } })).rejects.toThrow();
    const outside = await listen({ publicUrl: "https://game.test" });
    (await dial(portOf(outside), { headers: { origin: "https://game.test" } })).ws.terminate();
    await expect(dial(portOf(outside), { headers: { origin: `http://127.0.0.1:${portOf(outside)}` } })).rejects.toThrow();
    await outside.close();
  });

  it("трое входят по коду, едут, один теряет связь и возвращается", async () => {
    const [ta, tb, tc] = [await token(), await token(), await token()];
    const a = await dial();
    a.say(hello(ta, create()));
    const { code } = await a.room();
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    let b = await dial();
    // Код набирают и строчными буквами.
    b.say(hello(tb, { to: "code", code: code.toLowerCase() }));
    await b.room();
    const c = await dial();
    c.say(hello(tc, { to: "code", code }));
    await a.room((r) => r.seats.filter((s) => s.kind === "human").length === 3);
    // Задержку каждого меряет сервер и показывает всем.
    await a.until(() => a.said.some((m) => m.t === "room"));

    a.say({ t: "ready", ready: true, look: LOOK });
    b.say({ t: "ready", ready: true, look: { ...LOOK, car: "skat" } });
    c.say({ t: "ready", ready: true, look: { ...LOOK, car: "buksyr" } });
    const { start } = await a.room((r) => r.phase === "loading");
    expect(start!.entrants.map((e) => [e.spec.car, e.bot])).toEqual([["shershen", false], ["skat", false], ["buksyr", false], [expect.any(String), true]]);
    for (const x of [a, b, c]) x.say({ t: "loaded", n: start!.n });
    await a.until(() => a.shots.length > 5);

    // Нажатия доходят: сервер видит запас по тактам.
    const tick = () => {
      const io = new StateReader(a.shots.at(-1)!);
      const head = readHead(io, 4);
      return { margin: head.margin, tick: io.num() };
    };
    a.ws.send(packInputs(tick().tick + 20, [createCommands()]));
    await a.until(() => tick().margin !== -128);
    // Испорченные нажатия молча пропускаются.
    a.ws.send(Buffer.from([1, 2, 3]));
    a.ws.send(Buffer.from([77]));

    // Пока едешь здесь, второй машины в другой комнате не получить.
    const twin = await dial();
    twin.say(hello(tb, create(), { tab: "other-tab" }));
    expect(await twin.no()).toEqual({ t: "no", reason: "racing", code });
    const queued = await dial();
    queued.say(hello(tb, { to: "quick" }, { tab: "other-tab" }));
    expect(await queued.no()).toEqual({ t: "no", reason: "racing", code });

    b.ws.terminate();
    await a.room((r) => r.seats[1].kind === "human" && !r.seats[1].online);
    b = await dial();
    b.say(hello(tb, { to: "code", code }));
    expect(await b.room()).toMatchObject({ phase: "race", you: 1, start: { n: start!.n, seed: start!.seed } });
    await b.until(() => b.shots.length > 5);
    // Другое окно того же профиля спрашивает, а потом забирает управление.
    const other = await dial();
    other.say(hello(tb, { to: "code", code }, { tab: "other-tab" }));
    expect(await other.no()).toEqual({ t: "no", reason: "elsewhere" });
    const taking = await dial();
    taking.say(hello(tb, { to: "code", code }, { tab: "other-tab", takeover: true }));
    expect(await taking.room()).toMatchObject({ you: 1 });
    await b.closed();
    expect(b.said.at(-1)).toEqual({ t: "no", reason: "taken" });

    taking.say({ t: "ping", at: 42 });
    await taking.until(() => taking.said.some((m) => m.t === "pong" && m.at === 42));
    taking.say({ t: "leave" });
    await taking.closed();
    await a.room((r) => r.seats[1].kind !== "human");
    const { rows } = await db.query("select mode, status from races where id = $1", [start!.race]);
    expect(rows).toEqual([{ mode: "room", status: "open" }]);
    a.ws.terminate();
    c.ws.terminate();
  }, 30_000);

  it("свой гараж берётся из серверного профиля, а не из письма игры", async () => {
    const [ta, tb] = [await token(), await token()];
    const me = (await app.inject({ method: "GET", url: "/api/me", headers: { authorization: `Bearer ${ta}` } })).json();
    await db.query("update profiles set data = jsonb_set(data, '{cars,shershen,engine}', '3') where account_id = $1", [me.account.id]);
    const [a, b] = [await dial(), await dial()];
    a.say(hello(ta, create({ own: true })));
    const { code } = await a.room();
    b.say(hello(tb, { to: "code", code }));
    await b.room();
    a.say({ t: "ready", ready: true, look: { ...LOOK, car: "skat" } });
    b.say({ t: "ready", ready: true, look: LOOK });
    const { start } = await a.room((r) => r.phase === "loading");
    expect(start!.entrants.slice(0, 2).map((e) => [e.spec.car, e.spec.levels.engine])).toEqual([["shershen", 3], ["shershen", 1]]);
    a.ws.terminate();
    b.ws.terminate();
  });

  it("очередь быстрой игры: видно, сколько ждут, и из неё можно выйти", async () => {
    const [a, b] = [await dial(), await dial()];
    a.say(hello(await token(), { to: "quick" }));
    b.say(hello(await token(), { to: "quick" }));
    await a.until(() => a.said.some((m) => m.t === "queue" && m.people === 2));
    b.say({ t: "leave" });
    await b.closed();
    await a.until(() => a.said.at(-1)!.t === "queue" && (a.said.at(-1) as { people: number }).people === 1);
    a.ws.terminate();
  });

  it("четверо из очереди садятся в одну комнату, и гонка у них одна", async () => {
    const four = await Promise.all(Array.from({ length: 4 }, () => dial()));
    for (const c of four) c.say(hello(await token(), { to: "quick" }));
    const rooms = await Promise.all(four.map((c) => c.room((r) => r.phase === "loading")));
    expect(new Set(rooms.map((r) => r.start!.race)).size).toBe(1);
    expect(rooms.map((r) => r.you).sort()).toEqual([0, 1, 2, 3]);
    expect(rooms[0].start!.rated).toBe(true);
    for (const c of four) c.ws.terminate();
  });

  it("начатый кубок открывается по прежнему коду и после перезапуска сервера", async () => {
    const [ta, tb] = [await token(), await token()];
    const ids = await Promise.all([ta, tb].map(async (t) => (await app.inject({ method: "GET", url: "/api/me", headers: { authorization: `Bearer ${t}` } })).json().account.id as string));
    const run = "00000000-0000-4000-8000-00000000c001";
    await db.query("insert into cup_runs (id, cup, code, rules, sim, done) values ($1, 'port', 'CUPCUP', $2, $3, 1)", [run, { ...RULES, cup: "port" }, SIM_VERSION]);
    for (const [seat, id] of ids.entries()) await db.query("insert into cup_entries (run_id, seat, account_id, name, points, places) values ($1, $2, $3, 'Гонщик', 6, '[1]')", [run, seat, id]);
    const mine = (await app.inject({ method: "GET", url: "/api/me", headers: { authorization: `Bearer ${tb}` } })).json();
    expect(mine.series).toMatchObject([{ id: run, code: "CUPCUP", done: 1, of: 3 }]);

    const again = await listen();
    const at = portOf(again);
    const stranger = await dial(at);
    stranger.say(hello(await token(), { to: "code", code: "CUPCUP" }));
    expect(await stranger.no()).toEqual({ t: "no", reason: "not-found" });
    const [a, b] = [await dial(at), await dial(at)];
    b.say(hello(tb, { to: "code", code: "CUPCUP" }));
    a.say(hello(ta, { to: "series", id: run }));
    const [ra, rb] = [await a.room((r) => r.seats[1].kind === "human" && r.seats[1].online), await b.room((r) => r.seats[0].kind === "human" && r.seats[0].online)];
    expect([ra.you, rb.you, ra.code, rb.code]).toEqual([0, 1, "CUPCUP", "CUPCUP"]);
    expect(ra.series).toMatchObject({ id: run, done: 1 });
    await again.close();
  });

  it("выключенный режим отвечает, что он выключен, а тестеру открыт", async () => {
    const quiet = await listen({ switches: readSwitches("rooms=testers,quick=off") });
    const at = portOf(quiet);
    const t = await token();
    const [one, two] = [await dial(at), await dial(at)];
    one.say(hello(t, create()));
    two.say(hello(t, { to: "quick" }));
    expect([await one.no(), await two.no()]).toEqual([{ t: "no", reason: "off" }, { t: "no", reason: "off" }]);
    await db.query("update accounts set tester = true");
    const tester = await dial(at);
    tester.say(hello(t, create()));
    await tester.room();
    await db.query("update accounts set tester = false");
    await quiet.close();
  });

  it("выключенные трассы с высотой не открыть и письмом мимо меню", async () => {
    const flat = await listen({ switches: readSwitches("height=off") });
    const at = portOf(flat);
    const refused = async (rules: Partial<RoomRules>) => {
      const c = await dial(at);
      c.say(hello(await token(), create(rules)));
      return c.no();
    };
    expect(await refused({ track: "red-dunes" })).toEqual({ t: "no", reason: "off" });
    expect(await refused({ cup: "horizon" })).toEqual({ t: "no", reason: "off" });
    const host = await dial(at);
    host.say(hello(await token(), create()));
    const { rules } = await host.room();
    host.say({ t: "rules", rules: { ...rules, track: "neon-city" } });
    host.say({ t: "rules", rules: { ...rules, bots: !rules.bots } });
    // Первая перемена не прошла, вторая прошла.
    expect((await host.room((r) => r.rules.bots !== rules.bots)).rules.track).toBe(rules.track);
    await flat.close();
  });
});
