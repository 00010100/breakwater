import { beforeAll, describe, expect, it } from "vitest";
import type { TrackId } from "../../src/game/content/tracks";
import { loadPhysics } from "../../src/game/sim/sim";
import { equalSpec, type FromServer, type Payout, type RoomRules, type RoomView } from "../../src/online/room";
import { TRACK_KITS } from "../../tests/helpers";
import { type Entry, type Guest, type Line, type RaceRecord, MAX_RACING, Room, Rooms, type RoomWorld } from "../rooms";
import { LOOK } from "./lineup";

beforeAll(loadPhysics);

const TRACK = TRACK_KITS[0].id;
const RULES: RoomRules = { track: TRACK, cup: null, bots: true, level: "normal", own: false };
const GARAGE = equalSpec(LOOK);
const guest = (name: string, tab = name): Guest => ({ account: `id-${name}`, name, tab, look: LOOK, garage: GARAGE });

/** Игра на другом конце провода, без сети: запоминает, что ей сказали. */
class Ear implements Line {
  readonly said: FromServer[] = [];
  shots = 0;
  hung = false;
  seat = -1;
  at: Room | null = null;
  say = (m: FromServer) => void this.said.push(m);
  shot = () => void this.shots++;
  hangUp = () => void (this.hung = true);
  sit = (room: Room, seat: number) => void ([this.at, this.seat] = [room, seat]);
  get room(): RoomView {
    return this.said.filter((m) => m.t === "room").at(-1)!;
  }
  get last(): FromServer {
    return this.said.at(-1)!;
  }
}

/** Сервер без базы: записанные заезды складываются сюда. fail — сколько раз база ещё откажет. */
function fakeWorld() {
  const saved: RaceRecord[] = [];
  const world: RoomWorld & { saved: RaceRecord[]; hold: Promise<void> | null } = {
    saved,
    hold: null,
    kit: (track: TrackId) => TRACK_KITS.find((k) => k.id === track)!,
    begin: () => undefined,
    save: async (record) => {
      await world.hold;
      saved.push(record);
      return new Map(record.rows.flatMap((r): [string, Payout][] => (r.account ? [[r.account, { reward: r.reward, credits: r.reward, rating: null }]] : [])));
    },
  };
  return world;
}

/** Комната с людьми за столом. */
function open(names: readonly string[], rules: Partial<RoomRules> = {}, world = fakeWorld()) {
  const room = new Room("AAAAAA", false, { ...RULES, ...rules }, world, 0);
  const ears = names.map((name) => {
    const ear = new Ear();
    room.enter(guest(name), ear, 0);
    return ear;
  });
  return { room, ears, world };
}
type Table = ReturnType<typeof open>;

/** Прогнать часы. Игроки молчат, их машины ведёт автопилот, а через 30 с тишины заезд уже не их. */
const run = (room: { update(now: number): unknown }, from: number, seconds: number, stop = () => false) => {
  let now = from;
  while (now < from + seconds * 1000 && !stop()) room.update((now += 100));
  return now;
};
const agree = ({ room, ears }: Table, now: number) => ears.forEach((_, seat) => room.ready(seat, true, LOOK, GARAGE, now));
const go = (table: Table, now: number) => {
  agree(table, now);
  const { n } = table.ears[0].room.start!;
  table.ears.forEach((_, seat) => table.room.loaded(seat, n, now));
};
/** Дать обещаниям о записи исполниться. */
const settle = () => new Promise((done) => setTimeout(done, 0));
const raceEnds = (table: Table, from: number) => {
  // Кто отвалился, тот слышал ещё прошлый итог.
  const done = () => table.ears.some((e) => !e.hung && e.room.result !== null);
  const now = run(table.room, from, 700, done);
  expect(done()).toBe(true);
  return now;
};

describe("комната", () => {
  it.each([[["Оля"]], [["Оля", "Іван"]], [["Оля", "Іван", "Макс"]], [["Оля", "Іван", "Макс", "Ніка"]]])("%j: свободные места занимают боты, одному гонка не начинается", (names) => {
    const table = open(names);
    const [a] = table.ears;
    expect(a.room.seats.map((s) => s.kind)).toEqual([0, 1, 2, 3].map((i) => (i < names.length ? "human" : "bot")));
    agree(table, 0);
    if (names.length === 1) return expect(a.room.phase).toBe("lobby");
    expect(a.room.phase).toBe("loading");
    expect(a.room.start!.entrants.map((e) => [e.seat, e.bot])).toEqual([0, 1, 2, 3].map((i) => [i, i >= names.length]));
    // В рейтинг идёт только быстрая игра.
    expect(a.room.start!.rated).toBe(false);
    table.room.dispose();
  });

  it("без ботов едут только люди", () => {
    const table = open(["Оля", "Іван"], { bots: false });
    agree(table, 0);
    expect(table.ears[0].room.seats.slice(2)).toEqual([{ kind: "free" }, { kind: "free" }]);
    expect(table.ears[0].room.start!.entrants).toHaveLength(2);
    table.room.dispose();
  });

  it("пятому, а после старта и любому новому, места нет", () => {
    const full = open(["Оля", "Іван", "Макс", "Ніка"]);
    expect(full.room.enter(guest("Зайвий"), new Ear(), 0)).toBe("full");
    const table = open(["Оля", "Іван"]);
    go(table, 0);
    expect(table.room.enter(guest("Пізній"), new Ear(), 100)).toBe("full");
    full.room.dispose();
    table.room.dispose();
  });

  it("условия меняет только хозяин, и готовность при этом снимается", () => {
    const { room, ears } = open(["Оля", "Іван", "Макс"]);
    const [a, b] = ears;
    expect(a.room.seats.map((s) => s.kind === "human" && s.host)).toEqual([true, false, false, false]);
    room.ready(1, true, LOOK, GARAGE, 0);
    room.setRules(1, { ...RULES, level: "hard" }, 0);
    expect(a.room.rules.level).toBe("normal");
    expect(b.room.seats[1]).toMatchObject({ ready: true });
    room.setRules(0, { ...RULES, level: "hard", track: TRACK_KITS[1].id }, 0);
    expect(b.room.rules).toMatchObject({ level: "hard", track: TRACK_KITS[1].id });
    expect(b.room.seats[1]).toMatchObject({ ready: false });
    // Хозяин ушёл: условия меняет следующий.
    room.leave(0, 0);
    room.setRules(1, { ...RULES, bots: false }, 0);
    expect(b.room.rules.bots).toBe(false);
    expect(b.room.seats[1]).toMatchObject({ host: true });
    room.dispose();
  });

  it("равные условия берут заводские машины, свой гараж — улучшенные с сервера", () => {
    const strong = { ...GARAGE, car: "shershen", levels: { engine: 3, tyres: 2, hull: 3 } } as const;
    for (const own of [false, true]) {
      const { room, ears } = open(["Оля", "Іван"], { own });
      room.ready(0, true, { ...LOOK, car: "skat" }, strong, 0);
      room.ready(1, true, LOOK, GARAGE, 0);
      expect(ears[0].room.start!.entrants[0].spec).toMatchObject(own ? strong : { car: "skat", levels: { engine: 1, tyres: 1, hull: 1 } });
      room.dispose();
    }
  });

  it("едет, когда трасса собрана у всех, и не ждёт вечно", () => {
    const { room, ears } = open(["Оля", "Іван"]);
    const [a, b] = ears;
    agree({ room, ears } as Table, 0);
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
    room.dispose();

    const slow = open(["Оля", "Іван"]);
    agree(slow, 0);
    slow.room.loaded(0, 1, 100);
    run(slow.room, 100, 24);
    expect(slow.ears[0].room.phase).toBe("loading");
    run(slow.room, 24_100, 3);
    expect(slow.ears[0].room.phase).toBe("race");
    slow.room.dispose();
  });

  it("обрыв посреди гонки: место ждёт, та же вкладка возвращается без вопросов, чужой не проходит", () => {
    const table = open(["Оля", "Іван"]);
    const { room, ears } = table;
    const [a, b] = ears;
    go(table, 0);
    run(room, 0, 8);
    room.lose(1, b, 8000);
    expect(a.room.seats[1]).toMatchObject({ name: "Іван", online: false });
    run(room, 8000, 5);
    expect(room.enter(guest("Чужий"), new Ear(), 13_000)).toBe("full");
    const back = new Ear();
    expect(room.enter(guest("Іван"), back, 13_000)).toBe(1);
    expect(back.room).toMatchObject({ phase: "race", you: 1, start: { n: 1 } });
    run(room, 13_000, 1);
    expect(back.shots).toBeGreaterThan(15);
    // Старое соединение закрылось позже нового: место уже не его.
    room.lose(1, b, 14_000);
    expect(a.room.seats[1]).toMatchObject({ online: true });
    // Второй машины из-за возврата не появилось.
    expect(back.room.start!.entrants).toHaveLength(4);
    room.dispose();
  });

  it("второе окно спрашивает, забрать ли место, и двух мест один профиль не занимает", () => {
    const { room, ears } = open(["Оля", "Іван"]);
    const twin = new Ear();
    expect(room.enter(guest("Оля", "інша вкладка"), twin, 10)).toBe("elsewhere");
    expect(ears[0].hung).toBe(false);
    expect(room.enter(guest("Оля", "інша вкладка"), twin, 20, true)).toBe(0);
    expect(ears[0].last).toEqual({ t: "no", reason: "taken" });
    expect(ears[0].hung).toBe(true);
    expect(twin.room.seats.filter((s) => s.kind === "human")).toHaveLength(2);
    room.dispose();
  });

  it("место ушедшего из лобби освобождается, вышедший посреди гонки её не ломает", async () => {
    const one = open(["Оля", "Іван"]);
    one.room.lose(1, one.ears[1], 0);
    run(one.room, 0, 29);
    expect(one.ears[0].room.seats[1]).toMatchObject({ kind: "human", online: false });
    run(one.room, 29_000, 3);
    expect(one.ears[0].room.seats[1].kind).toBe("bot");
    one.room.dispose();

    const two = open(["Оля", "Іван"]);
    const [a] = two.ears;
    go(two, 0);
    run(two.room, 0, 6);
    two.room.leave(1, 6000);
    const { shots } = a;
    run(two.room, 6000, 2);
    expect(a.shots).toBeGreaterThan(shots + 30);
    raceEnds(two, 8000);
    // Кто вышел сам, тот не доехал, что бы ни сделала его машина без него.
    const left = a.room.result!.rows.find((r) => r.name === "Іван")!;
    expect(left).toMatchObject({ dnf: true, time: null });
    await settle();
    expect(two.world.saved[0].rows.find((r) => r.account === "id-Іван")).toMatchObject({ dnf: true, reward: 0 });
    two.room.dispose();
  });

  it("итог один на всех: места, времена и номер гонки, запись одна, потом реванш по согласию", async () => {
    const world = fakeWorld();
    let release = () => undefined as void;
    world.hold = new Promise((done) => (release = done));
    const table = open(["Оля", "Іван", "Макс"], {}, world);
    const { room, ears } = table;
    const [a, b, c] = ears;
    go(table, 0);
    // Посреди гонки готовность ничего не значит.
    room.ready(0, true, LOOK, GARAGE, 1000);
    expect(a.room.seats[0]).toMatchObject({ ready: false });
    const now = raceEnds(table, 0);
    const [ra, rb, rc] = [a, b, c].map((e) => e.room.result!);
    expect(ra.rows).toEqual(rb.rows);
    expect(ra.rows).toEqual(rc.rows);
    expect(new Set([ra.race, rb.race, rc.race]).size).toBe(1);
    expect(ra.rows.map((r) => r.place)).toEqual([1, 2, 3, 4]);
    expect(ra.rows.every((r) => r.time === null || Number.isInteger(r.time))).toBe(true);
    const times = ra.rows.flatMap((r) => (r.time === null ? [] : [r.time]));
    expect(times).toEqual([...times].sort((x, y) => x - y));
    // Пока база не ответила, так и говорим.
    expect(ra).toMatchObject({ state: "saving", mine: null });
    release();
    await settle();
    await settle();
    expect(a.room.result!.state).toBe("saved");
    expect(world.saved).toHaveLength(1);
    expect(world.saved[0]).toMatchObject({ mode: "room", id: ra.race, series: null });

    room.ready(0, true, LOOK, GARAGE, now);
    room.ready(1, true, LOOK, GARAGE, now);
    expect(b.room.seats[0]).toMatchObject({ ready: true });
    expect(b.room.phase).toBe("race");
    room.ready(2, true, LOOK, GARAGE, now);
    expect(b.room).toMatchObject({ phase: "loading", start: { n: 2 } });
    expect(b.room.start!.race).not.toBe(ra.race);
    room.dispose();
  });
});

describe("кубок в закрытой комнате", () => {
  /** Проехать этап и дождаться записи. */
  const stage = async (table: Table, now: number) => {
    const n = table.ears.find((e) => !e.hung)!.room.start!.n;
    table.ears.forEach((e, seat) => !e.hung && table.room.loaded(seat, n, now));
    const end = raceEnds(table, now);
    await settle();
    return end;
  };

  it("три этапа с перерывом, очки сходятся, таблица у всех одна", async () => {
    const table = open(["Оля", "Іван"], { cup: "port" });
    const { room, ears, world } = table;
    const [a, b] = ears;
    agree(table, 0);
    const tracks: string[] = [];
    let now = 0;
    for (let i = 1; i <= 3; i++) {
      expect(a.room.start!.stage).toMatchObject({ cup: "port", number: i, of: 3 });
      tracks.push(a.room.start!.track);
      now = await stage(table, now);
      expect(a.room.series!.done).toBe(i);
      expect(a.room.series!.rows.map(({ me: _, ...r }) => r)).toEqual(b.room.series!.rows.map(({ me: _, ...r }) => r));
      expect(a.room.series!.rows.reduce((sum, r) => sum + r.points, 0)).toBe(13 * i);
      if (i === 3) break;
      expect(a.room.next).toBe(30);
      // Условия начатого кубка не меняются.
      room.setRules(0, { ...RULES, level: "hard" }, now);
      expect(a.room.rules.level).toBe("normal");
      if (i === 1) agree(table, now);
      // На второй раз никто не нажал: этап начинается сам.
      else now = run(room, now, 32, () => a.room.phase === "loading");
      expect(a.room.phase).toBe("loading");
    }
    expect(tracks).toEqual(["terminal-07", "dry-dock", "quarry"]);
    expect(world.saved.map((r) => [r.mode, r.series!.done, r.series!.over])).toEqual([["room-cup", 1, false], ["room-cup", 2, false], ["room-cup", 3, true]]);
    expect(new Set(world.saved.map((r) => r.series!.id)).size).toBe(1);
    // Следующее согласие начинает новую серию.
    agree(table, now);
    expect(a.room.start!.stage).toMatchObject({ number: 1 });
    expect(a.room.series!.id).not.toBe(world.saved[0].series!.id);
    room.dispose();
  }, 60_000);

  it("за пропавшего едет бот и очков ему не приносит, а место за ним остаётся", async () => {
    const table = open(["Оля", "Іван", "Макс"], { cup: "port" });
    const { room, ears, world } = table;
    const [a, , c] = ears;
    agree(table, 0);
    let now = await stage(table, 0);
    const before = a.room.series!.rows.find((r) => r.name === "Макс")!.points;
    room.lose(2, c, now);
    c.hung = true;
    now = run(room, now, 40, () => a.room.phase === "loading");
    const stand = a.room.start!.entrants.find((e) => e.seat === 2)!;
    expect(stand).toMatchObject({ bot: true, stands: "Макс" });
    now = await stage(table, now);
    expect(a.room.series!.rows.find((r) => r.name === "Макс")).toMatchObject({ points: before, places: [expect.any(Number), null] });
    expect(world.saved[1].rows.find((r) => r.entrant.seat === 2)).toMatchObject({ account: null, points: null, reward: 0 });
    // Вернулся к третьему этапу: место его, никто чужой его не занял.
    expect(room.enter(guest("Чужий"), new Ear(), now)).toBe("full");
    const back = new Ear();
    expect(room.enter(guest("Макс", "новий телефон"), back, now)).toBe(2);
    table.ears[2] = back;
    agree(table, now);
    expect(back.room.start!.entrants.find((e) => e.seat === 2)).toMatchObject({ bot: false, name: "Макс" });
    room.dispose();
  }, 60_000);

  it("отложенный кубок продолжают с того же этапа тем же составом", async () => {
    const table = open(["Оля", "Іван"], { cup: "port" });
    const { room, ears, world } = table;
    agree(table, 0);
    room.later(0);
    expect(room.closed).toBe(false);
    await stage(table, 0);
    room.later(1);
    expect(room.closed).toBe(false);
    room.later(0);
    expect(room.closed).toBe(true);
    expect(ears[1].last).toEqual({ t: "no", reason: "later" });

    const { over: _, ...series } = world.saved[0].series!;
    const again = new Room("AAAAAA", false, world.saved[0].rules, world, 0, structuredClone(series));
    const [a, b] = [new Ear(), new Ear()];
    expect(again.enter(guest("Іван"), b, 0)).toBe(1);
    expect(again.enter(guest("Чужий"), new Ear(), 0)).toBe("full");
    expect(again.enter(guest("Оля"), a, 0)).toBe(0);
    expect(a.room.series).toMatchObject({ done: 1, of: 3 });
    const next = { room: again, ears: [a, b], world };
    agree(next, 0);
    expect(a.room.start).toMatchObject({ track: "dry-dock", stage: { number: 2 } });
    // Боты те же, что начинали.
    const bots = (entries: (Entry | null)[]) => entries.flatMap((e) => (e?.bot ? [e.bot] : []));
    expect(a.room.start!.entrants.filter((e) => e.bot).map((e) => e.id)).toEqual(bots(series.entries));
    again.dispose();
  }, 60_000);
});

describe("все комнаты сервера", () => {
  const seat = (rooms: Rooms, names: readonly string[], now = 0) => {
    const room = rooms.open(RULES, now)!;
    const ears = names.map((name) => {
      const ear = new Ear();
      room.enter(guest(name), ear, now);
      return ear;
    });
    return { room, ears, world: fakeWorld() };
  };

  it("при обновлении сервера лобби закрывается сразу, а начатая гонка доезжает и записывается", async () => {
    const world = fakeWorld();
    const rooms = new Rooms(world);
    const [waiting, riding] = [seat(rooms, ["Оля", "Іван"]), seat(rooms, ["Макс", "Ніка"])];
    go(riding, 0);
    let gone = false;
    void rooms.drain(0).then(() => (gone = true));
    expect(waiting.ears[0].last).toEqual({ t: "no", reason: "old-rules" });
    expect(waiting.ears[1].hung).toBe(true);
    expect(rooms.open(RULES, 0)).toBeNull();
    const [a] = riding.ears;
    let now = run(rooms, 0, 700, () => a.room.result !== null);
    expect(a.hung).toBe(false);
    await settle();
    expect(world.saved).toHaveLength(1);
    // Итоги можно успеть прочитать.
    now = run(rooms, now, 15, () => a.hung);
    expect(a.hung).toBe(false);
    expect(gone).toBe(false);
    run(rooms, now, 10, () => a.hung);
    expect(a.last).toEqual({ t: "no", reason: "old-rules" });
    expect(rooms.find(riding.room.code)).toBeNull();
    await settle();
    expect(gone).toBe(true);
  });

  it("незаписанный итог держит сервер, даже когда все игроки ушли", async () => {
    const world = fakeWorld();
    let release = () => undefined as void;
    world.hold = new Promise((done) => (release = done));
    const rooms = new Rooms(world);
    const table = seat(rooms, ["Оля", "Іван"]);
    go(table, 0);
    let now = run(rooms, 0, 700, () => table.ears[0].room.result !== null);
    table.ears.forEach((e, i) => table.room.lose(i, e, now));
    let gone = false;
    void rooms.drain(now).then(() => (gone = true));
    now = run(rooms, now, 300);
    await settle();
    expect(gone).toBe(false);
    release();
    await settle();
    await settle();
    run(rooms, now, 1);
    await settle();
    expect(gone).toBe(true);
    expect(world.saved).toHaveLength(1);
  });

  it("при обновлении сервера ушедших игроков не ждём", async () => {
    const empty = new Rooms(fakeWorld());
    await empty.drain();
    const rooms = new Rooms(fakeWorld());
    const { room, ears } = seat(rooms, ["Оля", "Іван"]);
    go({ room, ears, world: fakeWorld() }, 0);
    const gone = rooms.drain(0);
    room.lose(0, ears[0], 100);
    rooms.update(200);
    expect(ears[1].hung).toBe(false);
    room.lose(1, ears[1], 300);
    rooms.update(400);
    await gone;
  });

  it("пустые комнаты закрываются, а часы без комнат стоят", () => {
    const rooms = new Rooms(fakeWorld());
    const { room, ears } = seat(rooms, ["Оля"]);
    rooms.update(500_000);
    expect(rooms.find(room.code)).toBe(room);
    room.lose(0, ears[0], 500_000);
    rooms.update(600_000);
    expect(rooms.find(room.code)).toBe(room);
    rooms.update(621_000);
    expect(rooms.find(room.code)).toBeNull();
    for (let i = 0; i < 200; i++) expect(rooms.open(RULES, 0)).not.toBeNull();
    expect(rooms.open(RULES, 0)).toBeNull();
    rooms.close();
  });

  it("пока сервер ведёт предельное число гонок, новую комнату он не открывает", () => {
    const rooms = new Rooms(fakeWorld());
    const tables = Array.from({ length: MAX_RACING }, (_, i) => seat(rooms, [`Оля ${i}`, `Іван ${i}`]));
    tables.slice(1).forEach((t) => go({ ...t, world: fakeWorld() }, 0));
    // Лобби процессор не занимают.
    expect(rooms.open(RULES, 0)).not.toBeNull();
    go({ ...tables[0], world: fakeWorld() }, 0);
    expect(rooms.load.racing).toBe(MAX_RACING);
    expect(rooms.open(RULES, 0)).toBeNull();
    rooms.close();
  });

  it("профиль сел в другую комнату: прежнее место свободно", () => {
    const rooms = new Rooms(fakeWorld());
    const [one, two] = [seat(rooms, ["Оля", "Іван"]), seat(rooms, ["Макс"])];
    two.room.enter(guest("Іван"), new Ear(), 0);
    rooms.vacate("id-Іван", two.room, 0);
    expect(one.ears[0].room.seats[1].kind).toBe("bot");
    expect(two.room.seatOf("id-Іван")).toBe(1);
    rooms.close();
  });
});

describe("быстрая игра", () => {
  const table = () => {
    const rooms = new Rooms(fakeWorld());
    rooms.quickTracks = [TRACK];
    const join = (name: string, rating: number, now: number) => {
      const ear = new Ear();
      rooms.wait(guest(name), rating, ear, now);
      return ear;
    };
    return { rooms, join };
  };

  it("четверо близкого уровня едут сразу, и такая гонка идёт в рейтинг", () => {
    const { rooms, join } = table();
    const ears = ["Оля", "Іван", "Макс", "Ніка"].map((n, i) => join(n, 1000 + 20 * i, 0));
    rooms.update(100);
    expect(ears.map((e) => e.seat)).toEqual([0, 1, 2, 3]);
    expect(ears[0].room).toMatchObject({ quick: true, phase: "loading", start: { rated: true, own: false } });
    expect(rooms.queue.size).toBe(0);
    rooms.close();
  });

  it("далёкие по уровню ждут десять секунд, потом едут с кем есть", () => {
    const { rooms, join } = table();
    const ears = ["Оля", "Іван", "Макс", "Ніка"].map((n, i) => join(n, 1000 + 300 * i, 0));
    rooms.update(9000);
    expect(ears[0].at).toBeNull();
    rooms.update(10_100);
    expect(ears.every((e) => e.at !== null)).toBe(true);
    rooms.close();
  });

  it("через двадцать секунд двоим и троим предлагают ботов, и нужно согласие", () => {
    const { rooms, join } = table();
    const [a, b, c] = ["Оля", "Іван", "Макс"].map((n) => join(n, 1000, 0));
    rooms.update(19_000);
    expect(a.last).toMatchObject({ t: "queue", people: 3, offer: false });
    // Рано согласиться нельзя: бот не должен занять место живого соперника.
    rooms.queue.agree(a, 19_000);
    rooms.update(20_100);
    expect(a.last).toMatchObject({ offer: true, agreed: 0, mine: false });
    rooms.queue.agree(a, 20_200);
    rooms.queue.agree(b, 20_300);
    rooms.update(20_400);
    expect(a.at).toBeNull();
    expect(c.last).toMatchObject({ agreed: 2, mine: false });
    // Третий молчит: дольше второго такого же срока его не ждут.
    rooms.update(40_100);
    expect(a.at).not.toBeNull();
    expect(a.at).toBe(b.at);
    expect(c.at).toBeNull();
    expect(a.room.start).toMatchObject({ rated: false });
    expect(a.room.start!.entrants.filter((e) => e.bot)).toHaveLength(2);
    rooms.close();
  });

  it("одному гонку с ботами вместо людей не подсовывают", () => {
    const { rooms, join } = table();
    const a = join("Оля", 1000, 0);
    rooms.queue.agree(a, 50_000);
    rooms.update(60_000);
    expect(a.at).toBeNull();
    expect(a.last).toMatchObject({ t: "queue", people: 1, waited: 60, offer: false });
    rooms.queue.leave(a, 60_000);
    rooms.update(60_100);
    expect(rooms.queue.size).toBe(0);
    rooms.close();
  });

  it("одно место в очереди на профиль", () => {
    const { rooms, join } = table();
    const [first, second] = [join("Оля", 1000, 0), join("Оля", 1000, 5000)];
    expect(first.last).toEqual({ t: "no", reason: "taken" });
    expect(rooms.queue.size).toBe(1);
    expect(second.last).toMatchObject({ people: 1, waited: 5 });
    rooms.close();
  });
});
