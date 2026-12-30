import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadPhysics } from "../../src/game/sim/sim";
import { createCommands } from "../../src/game/sim/types";
import type { DuoCar, DuoRoom, FromPlayer, FromServer } from "../../src/online/duo";
import { SIM_VERSION } from "../../src/online/rules";
import { packInputs, readHead, StateReader } from "../../src/online/wire";
import { TRACK_KITS } from "../../tests/helpers";
import { buildApp } from "../app";
import type { Db } from "../db";
import { inlineJudge } from "../judge";
import { type Guest, type Line, Room, Rooms } from "../rooms";
import { freshDb, withDb } from "./base";

beforeAll(loadPhysics);

const CAR: DuoCar = { car: "shershen", paint: "yellow", front: "rocket", trap: "oil" };
const guest = (name: string): Guest => ({ account: name, name, car: CAR });

/** Игра на другом конце провода, без сети: запоминает, что ей сказали. */
class Ear implements Line {
  readonly said: FromServer[] = [];
  shots = 0;
  hung = false;
  say = (m: FromServer) => void this.said.push(m);
  shot = () => void this.shots++;
  hangUp = () => void (this.hung = true);
  get room(): DuoRoom {
    return this.said.filter((m) => m.t === "room").at(-1)!;
  }
}

describe("комната на двоих", () => {
  const open = () => {
    const room = new Room("AAAAAA", TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0);
    const [a, b] = [new Ear(), new Ear()];
    room.enter(guest("Оля"), null, a, 0);
    room.enter(guest("Іван"), null, b, 0);
    return { room, a, b };
  };
  /** Прогнать часы комнаты. Игроки молчат, их машины ведёт автопилот. */
  const run = (room: Room, from: number, seconds: number, stop = () => false) => {
    let now = from;
    while (now < from + seconds * 1000 && !stop()) room.update((now += 100));
    return now;
  };
  const go = ({ room, a }: ReturnType<typeof open>, now: number) => {
    room.ready(0, true, CAR, now);
    room.ready(1, true, CAR, now);
    const { n } = a.room.start!;
    room.loaded(0, n, now);
    room.loaded(1, n, now);
  };

  it("едет, когда готовы оба и трасса собрана у обоих", () => {
    const { room, a, b } = open();
    room.ready(0, true, { ...CAR, paint: "red" }, 0);
    expect(b.room).toMatchObject({ phase: "lobby", you: 1, seats: [{ name: "Оля", ready: true }, { name: "Іван", ready: false }] });
    room.ready(1, true, CAR, 0);
    expect(a.room).toMatchObject({ phase: "loading", start: { n: 1, players: [{ paint: "red", name: "Оля" }, { name: "Іван" }] } });
    run(room, 0, 2);
    expect(a.shots).toBe(0);
    room.loaded(0, 1, 2000);
    room.loaded(1, 7, 2000);
    expect(a.room.phase).toBe("loading");
    room.loaded(1, 1, 2000);
    expect(a.room.phase).toBe("race");
    run(room, 2000, 2);
    // 20 снимков в секунду каждому.
    expect(a.shots).toBeGreaterThanOrEqual(38);
    expect(a.shots).toBeLessThanOrEqual(41);
    expect(b.shots).toBe(a.shots);
    // Ключ места знает только его хозяин.
    expect(a.room.key).not.toBe(b.room.key);
    expect(JSON.stringify(b.said)).not.toContain(a.room.key);
    room.dispose();
  });

  it("на «Кашалоте» против «Шершня» доезжают оба", () => {
    const table = open();
    const { room, a, b } = table;
    const big: DuoCar = { ...CAR, car: "kashalot", front: "shotgun" };
    room.ready(0, true, big, 0);
    room.ready(1, true, CAR, 0);
    expect(b.room.start!.players[0]).toMatchObject({ car: "kashalot", front: "shotgun" });
    for (const seat of [0, 1]) room.loaded(seat, a.room.start!.n, 0);
    const finished = () => a.said.filter((m) => m.t === "news").flatMap((m) => m.cars.slice(0, 2).flat()).filter((e) => e.type === "finish").length;
    run(room, 0, 400, () => finished() === 2);
    expect(finished()).toBe(2);
    room.dispose();
  });

  it("не ждёт вечно того, у кого трасса не собралась", () => {
    const { room, a } = open();
    room.ready(0, true, CAR, 0);
    room.ready(1, true, CAR, 0);
    room.loaded(0, 1, 100);
    run(room, 100, 24);
    expect(a.room.phase).toBe("loading");
    run(room, 24_100, 3);
    expect(a.room.phase).toBe("race");
    room.dispose();
  });

  it("доезжает до финиша и без игроков, потом реванш по согласию обоих", () => {
    const table = open();
    const { room, a, b } = table;
    go(table, 0);
    // Посреди гонки готовность не считается.
    room.ready(0, true, CAR, 1000);
    expect(a.room.seats[0]!.ready).toBe(false);
    const finished = () => a.said.filter((m) => m.t === "news").flatMap((m) => m.cars.slice(0, 2).flat()).filter((e) => e.type === "finish").length;
    const now = run(room, 0, 400, () => finished() === 2);
    expect(finished()).toBe(2);
    room.ready(0, true, CAR, now);
    expect(b.room.seats[0]!.ready).toBe(true);
    expect(b.room.phase).toBe("race");
    // Страницу обновили уже на итогах: снимок с финишем приходит сразу.
    const { shots } = b;
    room.loaded(1, 1, now);
    expect(b.shots).toBe(shots + 1);
    room.ready(1, true, CAR, now);
    expect(b.room).toMatchObject({ phase: "loading", start: { n: 2 }, seats: [{ ready: false }, { ready: false }] });
    room.dispose();
  });

  it("обрыв посреди гонки: место ждёт, по ключу возвращаются в тот же заезд", () => {
    const table = open();
    const { room, a, b } = table;
    go(table, 0);
    run(room, 0, 8);
    const { key } = b.room;
    room.lose(1, b, 8000);
    expect(a.room.seats[1]).toMatchObject({ name: "Іван", online: false });
    run(room, 8000, 5);
    const back = new Ear();
    // Чужой профиль с подсмотренным ключом не проходит, новый игрок тоже.
    expect(room.enter(guest("Чужий"), key, new Ear(), 13_000)).toBe("full");
    expect(room.enter(guest("Чужий"), null, new Ear(), 13_000)).toBe("full");
    expect(room.enter(guest("Іван"), key, back, 13_000)).toBe(1);
    expect(back.room).toMatchObject({ phase: "race", you: 1, start: { n: 1 } });
    expect(a.room.seats[1]).toMatchObject({ online: true });
    run(room, 13_000, 1);
    expect(back.shots).toBeGreaterThan(15);
    // Старое соединение закрылось позже нового: место уже не его.
    room.lose(1, b, 14_000);
    expect(a.room.seats[1]).toMatchObject({ online: true });
    room.dispose();
  });

  it("второе окно с тем же местом забирает его себе", () => {
    const { room, a } = open();
    const twin = new Ear();
    room.enter(guest("Оля"), a.room.key, twin, 10);
    expect(a.said.at(-1)).toEqual({ t: "no", reason: "taken" });
    expect(a.hung).toBe(true);
    expect(twin.room.you).toBe(0);
    room.dispose();
  });

  it("одного профиля в двух окнах хватает на оба места", () => {
    const room = new Room("AAAAAA", TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0);
    const b = new Ear();
    room.enter(guest("Оля"), null, new Ear(), 0);
    room.enter(guest("Оля"), null, b, 0);
    expect(b.room.seats.map((s) => s!.name)).toEqual(["Оля", "Оля (2)"]);
    room.dispose();
  });

  it("место ушедшего из лобби освобождается, вышедший посреди гонки её не ломает", () => {
    const one = open();
    one.room.lose(1, one.b, 0);
    run(one.room, 0, 29);
    expect(one.a.room.seats[1]).toMatchObject({ online: false });
    run(one.room, 29_000, 3);
    expect(one.a.room.seats[1]).toBeNull();
    one.room.dispose();

    const two = open();
    go(two, 0);
    run(two.room, 0, 6);
    two.room.leave(1, 6000);
    const { shots } = two.a;
    run(two.room, 6000, 2);
    expect(two.a.shots).toBeGreaterThan(shots + 30);
    expect(two.a.room).toMatchObject({ phase: "race", seats: [{ name: "Оля" }, null] });
    two.room.dispose();
  });

  it("при обновлении сервера лобби закрывается сразу, а начатая гонка доезжает", async () => {
    const rooms = new Rooms();
    const table = () => {
      const room = rooms.open(TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0)!;
      const [a, b] = [new Ear(), new Ear()];
      room.enter(guest("Оля"), null, a, 0);
      room.enter(guest("Іван"), null, b, 0);
      return { room, a, b };
    };
    const [waiting, riding] = [table(), table()];
    go(riding, 0);
    let gone = false;
    void rooms.drain(0).then(() => (gone = true));
    expect(waiting.a.said.at(-1)).toEqual({ t: "no", reason: "old-rules" });
    expect(waiting.b.hung).toBe(true);
    expect(rooms.open(TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0)).toBeNull();

    let now = 0;
    const until = (stop: () => boolean, seconds: number) => {
      const end = now + seconds * 1000;
      while (now < end && !stop()) rooms.update((now += 100));
      return stop();
    };
    const { a, room } = riding;
    const finished = () => a.said.filter((m) => m.t === "news").flatMap((m) => m.cars.slice(0, 2).flat()).filter((e) => e.type === "finish").length;
    expect(until(() => a.hung, 30)).toBe(false);
    expect(until(() => finished() === 2, 400)).toBe(true);
    // Итоги можно успеть прочитать.
    expect(until(() => a.hung, 15)).toBe(false);
    expect(gone).toBe(false);
    expect(until(() => a.hung, 10)).toBe(true);
    expect(a.said.at(-1)).toEqual({ t: "no", reason: "old-rules" });
    expect(rooms.find(room.code)).toBeNull();
    await Promise.resolve();
    expect(gone).toBe(true);
  });

  it("при обновлении сервера реванша и ушедших игроков не ждём", async () => {
    const empty = new Rooms();
    await empty.drain();
    const rooms = new Rooms();
    const room = rooms.open(TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0)!;
    const [a, b] = [new Ear(), new Ear()];
    room.enter(guest("Оля"), null, a, 0);
    room.enter(guest("Іван"), null, b, 0);
    go({ room, a, b }, 0);
    const gone = rooms.drain(0);
    room.lose(0, a, 100);
    rooms.update(200);
    expect(b.hung).toBe(false);
    room.lose(1, b, 300);
    rooms.update(400);
    await gone;
  });

  it("пустые комнаты закрываются, а часы без комнат стоят", () => {
    const rooms = new Rooms();
    const room = rooms.open(TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0)!;
    const ear = new Ear();
    room.enter(guest("Оля"), null, ear, 0);
    rooms.update(500_000);
    expect(rooms.find(room.code)).toBe(room);
    room.lose(0, ear, 500_000);
    rooms.update(600_000);
    expect(rooms.find(room.code)).toBe(room);
    rooms.update(621_000);
    expect(rooms.find(room.code)).toBeNull();
    for (let i = 0; i < 200; i++) expect(rooms.open(TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0)).not.toBeNull();
    expect(rooms.open(TRACK_KITS[0].id, "normal", TRACK_KITS[0], 0)).toBeNull();
    rooms.close();
  });
});

withDb("сокет живых гонок", () => {
  let db: Db;
  let app: FastifyInstance;
  let port: number;
  beforeAll(async () => {
    db = await freshDb("rooms_tests");
    app = buildApp({ db, judge: inlineJudge, botToken: "" });
    await app.listen({ host: "127.0.0.1", port: 0 });
    port = (app.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await app?.close();
    await db?.end();
  });

  const token = async (): Promise<string> => (await app.inject({ method: "POST", url: "/api/session/guest" })).json().token;
  const hello = (t: string, extra: Partial<Extract<FromPlayer, { t: "hello" }>> = {}): FromPlayer => ({
    t: "hello", token: t, sim: SIM_VERSION, room: null, key: null, track: TRACK_KITS[0].id, level: "normal", car: CAR, ...extra,
  });

  /** Соединение игры: письма складываются, их можно дождаться. */
  const dial = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.binaryType = "nodebuffer";
    const said: FromServer[] = [];
    const shots: Buffer[] = [];
    let closed = false;
    ws.on("message", (data, binary) => (binary ? shots.push(data as Buffer) : said.push(JSON.parse(String(data)) as FromServer)));
    ws.on("close", () => (closed = true));
    ws.on("error", () => undefined);
    await new Promise((done) => ws.once("open", done));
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
      room: (fits: (r: DuoRoom) => boolean = () => true) => until(() => said.findLast((m) => m.t === "room" && fits(m)) as DuoRoom | undefined),
    };
  };

  it("чужих и мусор не пускает", async () => {
    const good = await token();
    const cases: [string | Buffer, string | null][] = [
      ["не json", "bad-request"],
      ["null", "bad-request"],
      ['{"t":"hello"}', "bad-request"],
      ['{"t":"ready","ready":true}', "bad-request"],
      [JSON.stringify(hello("x".repeat(40))), "unauthorized"],
      [JSON.stringify(hello(good, { sim: SIM_VERSION + 1 })), "old-rules"],
      [JSON.stringify(hello(good, { room: "NOSUCH" })), "not-found"],
      [JSON.stringify(hello(good, { level: "nightmare" as "hard" })), "bad-request"],
      [JSON.stringify(hello(good, { car: { ...CAR, front: "oil" as "rocket" } })), "bad-request"],
      [JSON.stringify(hello(good, { car: { ...CAR, car: "tank" as "skat" } })), "bad-request"],
      // Слишком длинное письмо рвёт соединение без разговоров.
      ["x".repeat(5000), null],
    ];
    for (const [text, reason] of cases) {
      const c = await dial();
      c.ws.send(text);
      await c.closed();
      expect(c.said.at(-1) ?? null, String(text).slice(0, 60)).toEqual(reason && { t: "no", reason });
    }
    const wrong = new WebSocket(`ws://127.0.0.1:${port}/other`);
    await expect(new Promise((done, fail) => wrong.once("open", done).once("error", fail))).rejects.toThrow();
  });

  it("двое входят по коду, едут, один теряет связь и возвращается", async () => {
    const [ta, tb] = [await token(), await token()];
    const a = await dial();
    a.say(hello(ta));
    const { code } = await a.room();
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    let b = await dial();
    // Код набирают и строчными буквами.
    b.say(hello(tb, { room: code.toLowerCase() }));
    const mine = await b.room();
    const third = await dial();
    third.say(hello(await token(), { room: code }));
    await third.closed();
    expect(third.said).toEqual([{ t: "no", reason: "full" }]);

    a.say({ t: "ready", ready: true, car: CAR });
    b.say({ t: "ready", ready: true, car: { ...CAR, car: "skat" } });
    const { start } = await a.room((r) => r.phase === "loading");
    expect(start!.players[1].car).toBe("skat");
    for (const c of [a, b]) c.say({ t: "loaded", n: start!.n });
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

    b.ws.terminate();
    await a.room((r) => r.seats[1]?.online === false);
    b = await dial();
    b.say(hello(tb, { room: code, key: mine.key }));
    expect(await b.room()).toMatchObject({ phase: "race", you: 1, start: { n: start!.n, seed: start!.seed } });
    await b.until(() => b.shots.length > 5);
    b.say({ t: "ping", at: 42 });
    await b.until(() => b.said.some((m) => m.t === "pong" && m.at === 42));
    b.say({ t: "leave" });
    await b.closed();
    await a.room((r) => r.seats[1] === null);
    a.ws.terminate();
  }, 30_000);
});
