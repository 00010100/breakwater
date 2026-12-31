import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { CARS, SHERSHEN, WIDEST } from "../src/game/content/cars";
import { CHANCES, type Drop, DROP_ROWS, dropFor, type DropRow, isBoost, type Opener, RESPAWN_SECONDS, rowFor } from "../src/game/content/drops";
import { CRATE_HALF, ITEM_IDS, type ItemId } from "../src/game/content/items";
import { COMBAT, ROCKET, SHOTGUN, TRAPS } from "../src/game/content/weapons";
import { launchAt } from "../src/game/meter";
import { lot } from "../src/game/sim/crates";
import type { Racer } from "../src/game/sim/racer";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { firstWall } from "../src/game/sim/track";
import { trapAt } from "../src/game/sim/traps";
import { type Commands, createCommands } from "../src/game/sim/types";
import { StateReader, StateWriter } from "../src/online/wire";
import { flying, hold, track, TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const gas = createCommands();
const [ROW] = track.rows;
const SPOT_OFFSET = ROW.spots[1].offset;
/** Четвёртый с отставанием в девять секунд. */
const opener9: Opener = { place: 4, ahead: 9, behind: null, alone: false, whole: true, frenzied: false, jammable: true, dry: 0 };

/** Машины на прямой «Терміналу 07», первый круг уже начат. offset — вправо от середины дороги. */
class Lane {
  readonly sim: Simulation;
  constructor(spots: readonly { at: number; offset: number }[], seed = 1) {
    this.sim = new Simulation(track, spots.map((grid, i) => ({ id: `c${i}`, def: SHERSHEN, grid })), { items: true, seed });
    this.sim.racers.forEach((racer, i) => {
      racer.race.lap = 1;
      racer.race.nextGate = track.gates.findIndex((g) => g.at > spots[i].at);
      racer.distance = racer.location.progress;
    });
  }
  get cars() {
    return this.sim.racers;
  }
  get crates() {
    return this.sim.crates.rows[0].crates;
  }
  step(...commands: (Commands | undefined)[]): void {
    this.sim.step(this.cars.map((_, i) => commands[i] ?? hold));
  }
  /** Разобрать касания там, где машины сейчас: без физики и правил гонки. */
  settle(): void {
    this.sim.arsenal.update(SIM_DT, []);
    this.sim.crates.update([]);
  }
  /** Ехать не дольше seconds секунд, пока не случится done. Возвращает, кто что подобрал. */
  run(seconds: number, commands: readonly (Commands | undefined)[] = [], done: () => boolean = () => false): { car: string; item: ItemId; place: number }[] {
    const got: { car: string; item: ItemId; place: number }[] = [];
    for (let i = 0; i < seconds * 60 && !done(); i++) {
      this.step(...commands);
      for (const r of this.cars) for (const e of r.events) if (e.type === "pickup") got.push({ car: r.id, item: e.item, place: e.place });
    }
    return got;
  }
}

describe("ряды ящиков", () => {
  it.each(TRACK_KITS.map((k) => [k.name, k.track] as const))("%s: три ряда за круг, хотя бы два по четыре, место каждой машине", (_, t) => {
    expect(t.rows).toHaveLength(3);
    expect(t.rows.filter((r) => r.spots.length === 4).length).toBeGreaterThanOrEqual(2);
    for (const { at, spots, id } of t.rows) {
      const { paved } = t.main.at(at);
      // Ровно столько, сколько встанет машин в ряд: коридор на машину и запас до бортов.
      expect(spots.length * (WIDEST + 0.5) + 1, id).toBeLessThanOrEqual(2 * paved);
      const gaps = spots.slice(1).map((q, i) => q.offset - spots[i].offset);
      for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0], 6);
      expect(spots[0].offset).toBeCloseTo(-spots.at(-1)!.offset, 6);
      expect(paved - Math.abs(spots[0].offset)).toBeGreaterThan(CRATE_HALF);
    }
  });

  it.each(TRACK_KITS.map((k) => [k.name, k.track] as const))("%s: ряд виден с дороги за 1,5 с на полном ходу, стоит не на развилке и не на полосе заряда", (_, t) => {
    const top = Math.max(...CARS.map((c) => c.maxSpeed));
    for (const { at, spots, id } of t.rows) {
      // Там, где дороги расходятся и сходятся, ящика нет. Между ними на открытой дороге он может стоять.
      for (const b of t.branches) for (const fork of [b.from, b.to]) expect(at > fork - 10 && at < fork + 25, id).toBe(false);
      for (const s of t.strips) if (s.path === "main") expect(at > s.from - 8 && at < s.to + 8, id).toBe(false);
      for (let d = 4; d <= 1.5 * top; d += 4) {
        const eye = t.main.spot(at - d, 0);
        for (const q of spots) expect(firstWall(t, eye, q), `${id}, ${d} м до ряда`).toBeNull();
      }
    }
  });
});

describe("подбор", () => {
  it("ящик один на всех: достаётся первому, второй проезжает пустое место", () => {
    const { offset } = ROW.spots[1];
    const lane = new Lane([{ at: ROW.at - 20, offset }, { at: ROW.at - 30, offset }]);
    const got = lane.run(5, [gas, gas]);
    expect(got.map((g) => g.car)).toEqual(["c0"]);
    expect(lane.cars[1].fighter.item).toBeNull();
    expect(lane.crates.map((c) => c.wait > 0)).toEqual([false, true, false, false]);
  });

  it("за один такт спор решает время касания, а не порядок машин", () => {
    const { offset } = ROW.spots[2];
    for (const early of [0, 1]) {
      const lane = new Lane([0, 1].map(() => ({ at: ROW.at - 30, offset })));
      // Обе прозрачны друг для друга и касаются ящика внутри одного такта: одна на 10 см раньше.
      lane.cars.forEach((r, i) => {
        const nose = CRATE_HALF + SHERSHEN.length / 2;
        const at = track.main.offsetPoint(ROW.at - nose - (i === early ? 0.1 : 0.2), offset);
        const { tx, ty } = track.main.at(ROW.at);
        Object.assign(r.car, at);
        Object.assign(r.from, at);
        r.car.x += tx * 0.5;
        r.car.y += ty * 0.5;
      });
      lane.settle();
      expect(lane.cars.map((r) => r.fighter.item !== null)).toEqual([early === 0, early === 1]);
    }
  });

  it("точная ничья — жребий по зерну: повторяется и никому не отдаёт преимущества", () => {
    const { x, y } = ROW.spots[0];
    const winner = (seed: number) => {
      const lane = new Lane([0, 1].map(() => ({ at: ROW.at - 30, offset: 0 })), seed);
      for (const r of lane.cars) {
        Object.assign(r.car, { x, y });
        Object.assign(r.from, { x, y });
      }
      lane.settle();
      const got = lane.cars.map((r) => r.fighter.item);
      expect(got.filter((q) => q !== null)).toHaveLength(1);
      return got[0] === null ? 1 : 0;
    };
    const wins = Array.from({ length: 200 }, (_, seed) => winner(seed));
    expect(wins.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, seed) => winner(seed)));
    const second = wins.reduce<number>((a, b) => a + b, 0);
    expect(second).toBeGreaterThan(70);
    expect(second).toBeLessThan(130);
  });

  it("боком через два ящика машина берёт один", () => {
    const [a, b] = ROW.spots;
    const lane = new Lane([{ at: ROW.at - 30, offset: 0 }]);
    const [racer] = lane.cars;
    // Кузов поперёк дороги накрывает оба ящика.
    Object.assign(racer.car, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, heading: Math.PI });
    Object.assign(racer.from, { x: racer.car.x, y: racer.car.y });
    lane.settle();
    expect(lane.crates.filter((c) => c.wait > 0)).toHaveLength(1);
    lane.settle();
    expect(lane.crates.filter((c) => c.wait > 0)).toHaveLength(1);
  });

  it("с занятым слотом ящик остаётся целым, предмет не меняется", () => {
    const lane = new Lane([{ at: ROW.at - 12, offset: ROW.spots[1].offset }]);
    const [racer] = lane.cars;
    racer.fighter.item = "shield";
    expect(lane.run(2.5, [gas])).toEqual([]);
    expect(racer.location.progress).toBeGreaterThan(ROW.at + 5);
    expect(racer.fighter.item).toBe("shield");
    expect(lane.crates.every((c) => c.wait === 0)).toBe(true);
    expect(racer.race.taken).toEqual([0, 0, 0]);
  });

  it("ящик возвращается через 7 с, а под стоящей машиной ждёт, пока она уедет", () => {
    const { offset } = ROW.spots[1];
    const lane = new Lane([{ at: ROW.at - 9, offset }]);
    const [racer] = lane.cars;
    lane.run(4, [gas], () => lane.crates[1].wait > 0);
    // Остановилась ровно на месте ящика.
    launchAt(racer, 0);
    racer.fighter.item = null;
    const again = lane.run(RESPAWN_SECONDS + 3);
    expect(again).toEqual([]);
    expect(lane.crates[1].wait).toBe(1);
    lane.run(3, [gas], () => lane.crates[1].wait === 0);
    expect(lane.crates[1]).toMatchObject({ wait: 0, turn: 1 });
  });

  it("возврат назад и новый проезд через ряд на том же круге ничего не дают, на следующем — дают", () => {
    const lane = new Lane([{ at: ROW.at - 9, offset: ROW.spots[1].offset }]);
    const [racer] = lane.cars;
    expect(lane.run(2.5, [gas])).toHaveLength(1);
    const back = () => {
      racer.fighter.item = null;
      const p = track.main.offsetPoint(ROW.at - 12, ROW.spots[2].offset);
      Object.assign(racer.from, p);
      Object.assign(racer.car, p);
      lane.settle();
      Object.assign(racer.car, track.main.offsetPoint(ROW.at, ROW.spots[2].offset));
      lane.settle();
      return racer.fighter.item !== null;
    };
    expect(back()).toBe(false);
    racer.distance += track.main.length;
    racer.before = racer.distance;
    expect(back()).toBe(true);
    expect(racer.race.taken).toEqual([2, 0, 0]);
  });

  it("до линии старта, прозрачной после возврата и финишировавшей ящики не достаются", () => {
    const stand = (change: (lane: Lane) => void, command = hold) => {
      const lane = new Lane([{ at: ROW.at, offset: ROW.spots[1].offset }]);
      change(lane);
      lane.step(command);
      return lane.cars[0].fighter.item;
    };
    expect(stand(() => undefined)).not.toBeNull();
    expect(stand(({ cars }) => void (cars[0].race.lap = 0))).toBeNull();
    expect(stand(() => undefined, { ...hold, reset: true })).toBeNull();
    expect(stand(({ cars }) => void (cars[0].race.finish = 1))).toBeNull();
  });

  it("место берётся в миг касания: обогнал в том же такте — шансы уже новые", () => {
    const { offset } = ROW.spots[1];
    const lane = new Lane([{ at: ROW.at, offset }, { at: ROW.at, offset: 7 }]);
    const [a, b] = lane.cars;
    // За такт первая проехала 2 м, вторая 0,1 м: в начале такта первая ехала позади.
    Object.assign(a, { before: 99, distance: 101 });
    Object.assign(b, { before: 100, distance: 100.1 });
    const place = (t: number) => {
      const p = track.main.offsetPoint(ROW.at, offset);
      const { tx, ty } = track.main.at(ROW.at);
      const nose = CRATE_HALF + SHERSHEN.length / 2;
      a.from.x = p.x - tx * (nose + 2 * t);
      a.from.y = p.y - ty * (nose + 2 * t);
      Object.assign(a.car, { x: a.from.x + 2 * tx, y: a.from.y + 2 * ty });
      a.events = [];
      a.fighter.item = null;
      a.race.taken = [0, 0, 0];
      for (const c of lane.crates) c.wait = 0;
      lane.settle();
      const e = a.events.find((q) => q.type === "pickup");
      return e?.type === "pickup" ? e.place : 0;
    };
    expect([place(0.1), place(0.9)]).toEqual([2, 1]);
  });

  it("в испытании на время ящиков нет", () => {
    const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: -14, offset: 0 } }]);
    const [racer] = sim.racers;
    const driver = new Driver(track, SHERSHEN, { line: () => ROW.spots[1].offset });
    const cmd = createCommands();
    while (racer.race.laps.length < 1 && sim.time < 60) {
      driver.drive(racer.car, racer.location, cmd);
      sim.step([cmd]);
      expect(racer.fighter.item).toBeNull();
    }
    expect(sim.crates.rows).toEqual([]);
  });

  it("ящики переживают снимок, реванш ставит все на место", () => {
    const lane = new Lane([{ at: ROW.at - 9, offset: ROW.spots[1].offset }], 7);
    lane.run(2.5, [gas]);
    const io = new StateWriter();
    lane.sim.sync(io);
    const copy = new Lane([{ at: 0, offset: 0 }], 7);
    copy.sim.sync(new StateReader(io.done()));
    expect(copy.sim.crates.rows).toEqual(lane.sim.crates.rows);
    expect(copy.cars[0].race.taken).toEqual([1, 0, 0]);
    lane.sim.restart();
    expect(lane.crates.every((c) => c.wait === 0 && c.turn === 0)).toBe(true);
    expect(lane.cars[0]).toMatchObject({ race: { taken: [0, 0, 0], frenzied: false, dry: 0, eased: false }, fighter: { item: null, frenzy: 0 } });
  });
});

describe("шансы", () => {
  const ROLLS = 100_000;

  /** Открывает ящик на трассе, полной соперников. Чинить есть что, «Шаленства» ещё не было. */
  const opener = (change: Partial<Opener> = {}): Opener => ({ place: 2, ahead: 1, behind: 1, alone: false, whole: false, frenzied: false, jammable: true, dry: 0, ...change });
  /** Кто попадает в каждую строку таблицы. */
  const IN_ROW: Record<DropRow, Partial<Opener>> = {
    first: { place: 1, ahead: null },
    second: { place: 2 },
    third: { place: 3 },
    fourthClose: { place: 4, ahead: 2, behind: null },
    fourthMid: { place: 4, ahead: 5, behind: null },
    fourthFar: { place: 4, ahead: 9, behind: 1 },
    solo: { place: 4, ahead: null, behind: null, alone: true },
  };
  const each = (chance: (i: number) => number, n: number, change: Partial<Opener>): Drop[] => Array.from({ length: n }, (_, i) => dropFor(opener(change), chance(i)));

  it.each(DROP_ROWS)("строка %s: 100 000 розыгрышей ложатся в таблицу до половины процента", (row) => {
    const chances = CHANCES[row];
    expect(ITEM_IDS.reduce((sum, id) => sum + chances[id], 0)).toBe(100);
    const count = Object.fromEntries(ITEM_IDS.map((id) => [id, 0])) as Record<ItemId, number>;
    for (const drop of each((i) => lot(2026, 2, i % 3, i % 4, i), ROLLS, IN_ROW[row])) {
      expect(drop.row).toBe(row);
      count[drop.rolled] += 1;
    }
    for (const id of ITEM_IDS) expect(Math.abs((count[id] / ROLLS) * 100 - chances[id]), `${id}: ${count[id]}`).toBeLessThan(0.5);
  });

  it("таблица из файла: лидеру защита, дальнему четвёртому ускорение, последнему на трассе только оно", () => {
    expect(CHANCES.first).toEqual({ nitro: 8, frenzy: 0, interceptor: 2, shield: 25, repair: 25, impulse: 35, emp: 5 });
    expect(CHANCES.fourthFar).toEqual({ nitro: 45, frenzy: 30, interceptor: 15, shield: 3, repair: 4, impulse: 2, emp: 1 });
    expect(CHANCES.solo).toEqual({ nitro: 85, frenzy: 15, interceptor: 0, shield: 0, repair: 0, impulse: 0, emp: 0 });
  });

  it("четвёртому строку выбирает отставание: 3,00 и 7,00 ещё ближние, 3,01 и 7,01 уже дальше", () => {
    const row = (ahead: number | null) => rowFor({ place: 4, ahead, alone: false });
    expect([0, 3, 3.01, 7, 7.01, Infinity].map(row)).toEqual(["fourthClose", "fourthClose", "fourthMid", "fourthMid", "fourthFar", "fourthFar"]);
    expect(row(null)).toBe("fourthClose");
    // Остальным место важнее отставания.
    expect([1, 2, 3].map((place) => rowFor({ place, ahead: 20, alone: false }))).toEqual(["first", "second", "third"]);
  });

  it("бесполезное меняется: ремонт с целой бронёй, перехватчик без цели, волна вдали от всех, ЭМИ без цели", () => {
    const swaps = (change: Partial<Opener>) => new Map(each((i) => i / 4000, 4000, change).filter((d) => d.why).map((d) => [d.rolled, [d.item, d.why]] as const));
    expect(swaps({})).toEqual(new Map());
    expect(swaps({ whole: true })).toEqual(new Map([["repair", ["shield", "whole"]]]));
    expect(swaps({ place: 1, ahead: null })).toEqual(new Map([["interceptor", ["nitro", "no-target"]]]));
    expect(swaps({ frenzied: true })).toEqual(new Map([["frenzy", ["nitro", "again"]]]));
    expect(swaps({ ahead: 7.01, behind: 7.01 })).toEqual(new Map([["impulse", ["nitro", "isolated"]]]));
    expect(swaps({ ahead: 7, behind: 20 })).toEqual(new Map());
    expect(swaps({ jammable: false })).toEqual(new Map([["emp", ["nitro", "guarded"]]]));
    expect(swaps({ place: 3, ahead: null, behind: null })).toEqual(new Map([["interceptor", ["nitro", "no-target"]], ["impulse", ["nitro", "isolated"]]]));
  });

  it("два подбора без ускорения далеко позади — третий его гарантирует, а шанс «Шаленства» прежний", () => {
    const far = { place: 4, ahead: 9, behind: null };
    const plain = each((i) => i / 1000, 1000, { ...far, dry: 1 });
    const sure = each((i) => i / 1000, 1000, { ...far, dry: 2 });
    expect(plain.some((d) => !isBoost(d.item))).toBe(true);
    expect(sure.every((d) => isBoost(d.item))).toBe(true);
    expect(sure.filter((d) => d.item === "frenzy")).toHaveLength(300);
    expect(each((i) => i / 1000, 1000, { ...far, ahead: 6, dry: 2 }).some((d) => !isBoost(d.item))).toBe(true);
  });

  it("«Шаленство» выдаётся машине один раз за гонку, даже если его выбросили", () => {
    const lane = new Lane([{ at: ROW.at, offset: ROW.spots[1].offset }, ...[0, 1, 2].map((i) => ({ at: ROW.at + 40 + 8 * i, offset: 6 }))]);
    const [racer] = lane.cars;
    const got: ItemId[] = [];
    for (let i = 0; i < 400; i++) {
      racer.race.taken = [0, 0, 0];
      for (const c of lane.crates) c.wait = c.wait > 0 ? 1 : 0;
      lane.step({ ...hold, dump: true });
      for (const c of lane.crates) if (c.wait > 0) Object.assign(c, { wait: 0, turn: c.turn + 1 });
      for (const e of racer.events) if (e.type === "pickup") {
        expect(e.place).toBe(4);
        got.push(e.item);
      }
    }
    expect(got.length).toBeGreaterThan(150);
    expect(got.filter((q) => q === "frenzy")).toHaveLength(1);
    expect(racer.race.frenzied).toBe(true);
  });

  it("вышел в лидеры, не включив «Шаленство», — в слоте нитро, а включённое доигрывает", () => {
    const lane = new Lane([{ at: 40, offset: -3 }, { at: 60, offset: 3 }]);
    const [a, b] = lane.cars;
    a.fighter.item = "frenzy";
    lane.step();
    expect(a.fighter.item).toBe("frenzy");
    b.race.lap = 0;
    b.race.nextGate = 0;
    lane.step();
    expect(lane.sim.order[0]).toBe(a);
    expect(a.fighter.item).toBe("nitro");
    expect(a.events).toContainEqual({ type: "swapped", from: "frenzy", item: "nitro", why: "leader" });
    a.fighter.item = null;
    a.fighter.frenzy = 2;
    lane.step();
    expect(a.fighter.frenzy).toBeGreaterThan(1.9);
  });
});

describe("ящик ракетой", () => {
  const fire = { ...hold, fire: true };
  const [, SPOT] = ROW.spots;
  /** Машина в metres метрах перед вторым ящиком первого ряда, оружие уже разрешено. Остальные — где сказано. */
  const aimed = (metres: number, others: readonly { at: number; offset: number }[] = [], seed = 1) => {
    const lane = new Lane([{ at: ROW.at - metres, offset: SPOT.offset }, ...others], seed);
    lane.run(COMBAT.lockSeconds + 0.1);
    return lane;
  };
  const picks = (racer: Racer) => racer.events.filter((e) => e.type === "pickup");
  /** Прожить такты, пока ракета не кончится. Возвращает все подборы и события трассы. */
  const flight = (lane: Lane, seconds = 3) => {
    const log = { picks: [] as { car: string; how: string; row: string }[], world: [] as string[], kinds: [] as string[] };
    for (let i = 0; i < seconds * 60; i++) {
      lane.step();
      for (const r of lane.cars) for (const e of r.events) {
        log.kinds.push(`${r.id}:${e.type}`);
        if (e.type === "pickup") log.picks.push({ car: r.id, how: e.how, row: e.row });
      }
      log.world.push(...lane.sim.events.map((e) => e.type));
      if (lane.sim.arsenal.rockets.length === 0) break;
    }
    return log;
  };

  it("прямое попадание даёт предмет сразу, ракета исчезает без взрыва, соседние ящики на месте", () => {
    const lane = aimed(40);
    const [racer] = lane.cars;
    const { energy } = racer.fighter;
    expect(racer.prize?.crate).toBe(lane.crates[1]);
    lane.step(fire);
    expect(racer.fighter.energy).toBe(energy - 1);
    const log = flight(lane);
    expect(log.picks).toEqual([{ car: "c0", how: "rocket", row: ROW.id }]);
    expect(log.world).toEqual(["crate"]);
    expect(racer.fighter.item).not.toBeNull();
    expect(lane.crates.map((c) => c.wait > 0)).toEqual([false, true, false, false]);
    expect(racer.race.taken).toEqual([1, 0, 0]);
  });

  it("второй раз из ряда на этом круге не взять ни ракетой, ни кузовом, даже если предмет выброшен", () => {
    const lane = aimed(40);
    const [racer] = lane.cars;
    lane.step(fire);
    flight(lane);
    lane.step({ ...hold, dump: true });
    expect(racer.fighter.item).toBeNull();
    expect(racer.prize).toBeNull();
    racer.fighter.cooldown.front = 0;
    // Ящик рядом цел, но ракета летит сквозь него.
    Object.assign(racer.car, track.main.offsetPoint(ROW.at - 40, ROW.spots[2].offset));
    lane.sim.arsenal.rockets.push({ ...flying(racer), ...track.main.offsetPoint(ROW.at - 30, ROW.spots[2].offset) });
    expect(flight(lane).picks).toEqual([]);
    expect(lane.run(4, [gas])).toEqual([]);
    expect(racer.location.progress).toBeGreaterThan(ROW.at + 5);
  });

  it("с занятым слотом ракета пролетает сквозь ящики и ничего не портит", () => {
    const lane = aimed(40);
    const [racer] = lane.cars;
    racer.fighter.item = "shield";
    lane.step(fire);
    expect(racer.prize).toBeNull();
    const log = flight(lane);
    expect(log.picks).toEqual([]);
    expect(lane.crates.every((c) => c.wait === 0)).toBe(true);
    expect(log.world).toEqual(["blast"]);
    expect(racer.race.taken).toEqual([0, 0, 0]);
  });

  it("дробь и перехватчик ящиков не берут", () => {
    const lane = aimed(12);
    const [racer] = lane.cars;
    racer.fighter.loadout = { ...racer.fighter.loadout, front: SHOTGUN };
    lane.step(fire);
    expect(lane.sim.events.map((e) => e.type)).toEqual(["shot"]);
    expect(racer.prize).toBeNull();
    racer.fighter.item = "interceptor";
    lane.step({ ...hold, boost: true });
    expect(flight(lane).picks).toEqual([]);
    expect(lane.crates.every((c) => c.wait === 0)).toBe(true);
  });

  it("ящик, который успели забрать, ракету не останавливает", () => {
    const lane = aimed(60, [{ at: ROW.at + 200, offset: 0 }]);
    lane.step(fire);
    lane.crates[1].wait = 300;
    const log = flight(lane);
    expect(log.picks).toEqual([]);
    expect(log.world).toEqual(["blast"]);
  });

  it("машина, стена и мина ближе ящика останавливают ракету раньше", () => {
    const car = aimed(40, [{ at: ROW.at - 15, offset: SPOT.offset }]);
    car.step(fire);
    expect(car.cars[0].prize).toBeNull();
    expect(flight(car)).toMatchObject({ picks: [], world: ["blast"], kinds: ["c0:scored", "c1:hurt"] });

    const mined = aimed(40, [{ at: 300, offset: 0 }]);
    mined.sim.arsenal.traps.push(trapAt(track, { id: 70, def: TRAPS.mine, owner: "c1", ...track.main.offsetPoint(ROW.at - 10, SPOT.offset) }));
    mined.step(fire);
    expect(flight(mined)).toMatchObject({ picks: [], world: ["intercept"] });
  });

  it("ящик на линии огня ближе машины: к дальней цели ракету не уводит, а дальше машины — уводит как обычно", () => {
    const shoot = (target: { at: number; offset: number }) => {
      const lane = aimed(40, [target]);
      const [racer] = lane.cars;
      expect(racer.aim?.target).toBe(lane.cars[1]);
      lane.step(fire);
      return { off: lane.sim.arsenal.rockets[0].heading - racer.car.heading, prize: racer.prize?.distance };
    };
    expect(shoot({ at: ROW.at + 30, offset: SPOT.offset + 3 }).off).toBeCloseTo(0, 9);
    expect(Math.abs(shoot({ at: ROW.at - 20, offset: SPOT.offset + 2.6 }).off)).toBeGreaterThan(0.02);
  });

  it("шансы считаются по месту стрелка в миг попадания", () => {
    const lane = aimed(60, [{ at: ROW.at - 66, offset: 5 }]);
    const [racer, rival] = lane.cars;
    lane.step(fire);
    expect(lane.sim.order[0]).toBe(racer);
    // Пока ракета летит, соперник вырвался вперёд.
    launchAt(rival, 30);
    let place = 0;
    for (let i = 0; i < 90 && place === 0; i++) {
      lane.step(hold, gas);
      for (const e of racer.events) if (e.type === "pickup") place = e.place;
    }
    expect(place).toBe(2);
  });

  it("ряд за линией круга засчитывается следующему кругу, а за финишем ракета летит сквозь", () => {
    /** Стрелок в конце круга lap из laps, ракета уже у первого ряда следующего. */
    const over = (lap: number, laps: number) => {
      const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: 0, offset: 0 } }], { items: true, laps });
      const [racer] = sim.racers;
      while (racer.race.time < COMBAT.lockSeconds + 0.1) sim.step([hold]);
      Object.assign(racer.car, track.main.offsetPoint(track.main.length - 20, 0));
      Object.assign(racer.race, { lap, nextGate: 0, taken: [lap, lap, lap] });
      racer.distance = lap * track.main.length - 20;
      racer.before = racer.distance;
      sim.arsenal.rockets.push({ ...flying(racer), ...track.main.offsetPoint(ROW.at - 5, SPOT.offset), px: 0, py: 0 });
      sim.arsenal.update(SIM_DT * 6, []);
      sim.crates.update([]);
      return { taken: racer.race.taken, got: picks(racer).length };
    };
    expect(over(1, 3)).toEqual({ taken: [2, 1, 1], got: 1 });
    expect(over(2, 3)).toEqual({ taken: [3, 2, 2], got: 1 });
    expect(over(3, 3)).toEqual({ taken: [3, 3, 3], got: 0 });
  });

  it("взял ракетой следующий круг — кузовом из того же ряда на нём уже не взять", () => {
    const lane = aimed(40);
    const [racer] = lane.cars;
    racer.race.taken = [2, 0, 0];
    racer.distance += track.main.length;
    expect(lane.sim.crates.shots(flying(racer), racer.car, SPOT)).toEqual([]);
  });

  /** Кузов и ракета у одного ящика: на какой доле такта каждый его касается. */
  const race = (body: number, shot: number | null, seed = 1, second: number | null = null) => {
    const lane = new Lane([{ at: ROW.at - 30, offset: 0 }, { at: ROW.at - 60, offset: 5 }, { at: ROW.at - 62, offset: -5 }], seed);
    const { tx, ty } = track.main.at(ROW.at);
    const STEP = 0.4;
    const [driver, gunner, other] = lane.cars;
    if (body >= 0) {
      const reach = CRATE_HALF + SHERSHEN.length / 2 + body * STEP;
      const from = { x: SPOT.x - tx * reach, y: SPOT.y - ty * reach };
      Object.assign(driver.car, { x: from.x + tx * STEP, y: from.y + ty * STEP });
      Object.assign(driver.from, from);
    }
    // Ракеты летят поперёк дороги с двух сторон, чтобы не задеть кузов.
    const send = (racer: Racer, t: number, side: number) => {
      const reach = CRATE_HALF + ROCKET.radius + t * STEP;
      const from = { x: SPOT.x + ty * reach * side, y: SPOT.y - tx * reach * side };
      lane.sim.arsenal.rockets.push({ ...flying(racer), id: 5 + side, ...from, px: from.x, py: from.y, heading: Math.atan2(-ty * side, tx * side), def: { ...ROCKET, speed: STEP * 60 } });
    };
    if (shot !== null) send(gunner, shot, 1);
    if (second !== null) send(other, second, -1);
    lane.settle();
    return { winner: lane.cars.findIndex((r) => r.fighter.item !== null), left: lane.sim.arsenal.rockets.map((r) => r.owner.id), taken: lane.cars.map((r) => r.race.taken[0]) };
  };

  it("в одном такте выигрывает тот, кто коснулся раньше, ровно вместе — кузов, а ракета летит дальше", () => {
    expect(race(0.2, 0.6)).toEqual({ winner: 0, left: ["c1"], taken: [1, 0, 0] });
    expect(race(0.6, 0.2)).toEqual({ winner: 1, left: [], taken: [0, 1, 0] });
    // Обоим ящик под носом с начала такта.
    expect(race(0, 0)).toEqual({ winner: 0, left: ["c1"], taken: [1, 0, 0] });
  });

  it("две ракеты в один миг: решает жребий, и он повторяется", () => {
    const winners = Array.from({ length: 60 }, (_, seed) => race(-1, 0, seed, 0));
    expect(winners.map((w) => w.winner)).toEqual(Array.from({ length: 60 }, (_, seed) => race(-1, 0, seed, 0).winner));
    const first = winners.filter((w) => w.winner === 1).length;
    expect(first).toBeGreaterThan(15);
    expect(first).toBeLessThan(45);
    for (const w of winners) {
      expect(w.left).toEqual([w.winner === 1 ? "c2" : "c1"]);
      expect(w.taken.reduce((a, b) => a + b, 0)).toBe(1);
    }
  });

  it("пустое место возвращается по тому же таймеру: 7 секунд", () => {
    const lane = aimed(40);
    lane.step(fire);
    flight(lane);
    expect(lane.crates[1].wait).toBe(RESPAWN_SECONDS * 60 - 1);
    lane.run(RESPAWN_SECONDS);
    expect(lane.crates[1]).toMatchObject({ wait: 0, turn: 1 });
  });
});

describe("последний на трассе и далеко отставший", () => {
  it("остался один — боевой предмет в слоте становится нитро, гаражные модули прежние, такой круг не рекорд", () => {
    for (const item of ITEM_IDS) {
      const lane = new Lane([{ at: 40, offset: 0 }, { at: 60, offset: 3 }]);
      const [racer, rival] = lane.cars;
      racer.fighter.item = item;
      lane.step();
      expect(racer.fighter.item).toBe(item);
      rival.race.finish = 1;
      lane.step();
      expect(racer.fighter.item).toBe(isBoost(item) ? item : "nitro");
      expect(racer.race.eased).toBe(!isBoost(item));
      if (!isBoost(item)) expect(racer.events).toContainEqual({ type: "swapped", from: item, item: "nitro", why: "alone" });
      expect(racer.fighter.loadout).toMatchObject({ front: { kind: "rocket" }, rear: { kind: "oil" } });
    }
  });

  it("в одиночку из ящиков выпадает только ускорение", () => {
    const got = new Set<ItemId>();
    for (let seed = 0; seed < 60; seed++) {
      const lane = new Lane([{ at: ROW.at, offset: SPOT_OFFSET }, { at: 60, offset: 3 }], seed);
      lane.cars[1].race.finish = 1;
      lane.step();
      const [e] = lane.cars[0].events.filter((q) => q.type === "pickup");
      expect(e).toMatchObject({ chances: "solo", why: null });
      got.add(lane.cars[0].fighter.item!);
      expect(lane.cars[0].race.eased).toBe(true);
    }
    expect([...got].sort()).toEqual(["frenzy", "nitro"]);
  });

  it("счётчик пустых подборов растёт только далеко позади и сбрасывается, когда машина догнала", () => {
    const lane = new Lane([0, 1, 2, 3].map((i) => ({ at: i === 0 ? ROW.at : ROW.at + 60 + 10 * i, offset: i === 0 ? SPOT_OFFSET : 3 })));
    const [racer, ...rivals] = lane.cars;
    // Соперники прошли следующие для машины ворота девять секунд назад.
    for (const r of rivals) r.race.splits = [1, 2];
    racer.race.splits = [1];
    racer.race.time = 11;
    racer.race.taken = [0, 0, 0];
    let seed = 0;
    while (CHANCES.fourthFar && isBoost(dropFor(opener9, lot(1, 2, 0, 1, seed)).item)) seed += 1;
    lane.crates[1].turn = seed;
    lane.step();
    const [e] = racer.events.filter((q) => q.type === "pickup");
    expect(e).toMatchObject({ chances: "fourthFar", gap: 9.02, place: 4 });
    expect(racer.race.dry).toBe(1);
    lane.step();
    expect(racer.race.dry).toBe(1);
    for (const r of rivals) r.race.splits = [10, 10.5];
    racer.race.splits = [10.2];
    lane.step();
    expect(racer.race.dry).toBe(0);
  });
});

describe("выброс предмета", () => {
  it.each(ITEM_IDS)("%s уходит из слота без цели, заряда и следа на дороге", (item) => {
    const lane = new Lane([{ at: 40, offset: 0 }, { at: 60, offset: 3 }]);
    const [racer] = lane.cars;
    racer.fighter.item = item;
    racer.fighter.energy = 0;
    lane.step({ ...hold, dump: true });
    expect(racer.events).toContainEqual({ type: "dumped", item });
    expect(racer.fighter.item).toBeNull();
    expect(lane.sim.arsenal.rockets).toEqual([]);
    expect(lane.sim.events).toEqual([]);
    expect(racer.fighter.loadout).toMatchObject({ front: { kind: "rocket" }, rear: { kind: "oil" } });
  });

  it("пустой слот: команда ничего не делает", () => {
    const lane = new Lane([{ at: 40, offset: 0 }]);
    lane.step({ ...hold, dump: true });
    expect(lane.cars[0].events).toEqual([]);
  });
});

it("внутри ряда ящиков ловушку не поставить, сразу за ним можно", () => {
  const drop = { ...hold, trap: true };
  for (const [at, laid] of [[ROW.at + 5, 0], [ROW.at + 14, 1]] as const) {
    const lane = new Lane([{ at, offset: 0 }]);
    lane.run(COMBAT.lockSeconds + 0.1);
    const { energy } = lane.cars[0].fighter;
    lane.step(drop);
    expect(lane.sim.arsenal.traps, `${at - ROW.at} м за рядом`).toHaveLength(laid);
    if (laid === 0) {
      expect(lane.cars[0].events).toContainEqual({ type: "denied", slot: "rear", reason: "room" });
      expect(lane.cars[0].fighter).toMatchObject({ energy, cooldown: { rear: 0 } });
    }
  }
  expect(trapAt(track, { id: 1, def: TRAPS.oil, owner: "x", x: ROW.spots[0].x, y: ROW.spots[0].y }).location.progress).toBeCloseTo(ROW.at, 0);
});
