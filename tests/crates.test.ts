import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { CARS, SHERSHEN, WIDEST } from "../src/game/content/cars";
import { CHANCES, dropFor, RESPAWN_SECONDS } from "../src/game/content/drops";
import { CRATE_HALF, ITEM_IDS, type ItemId } from "../src/game/content/items";
import { COMBAT, TRAPS } from "../src/game/content/weapons";
import { launchAt } from "../src/game/meter";
import { lot } from "../src/game/sim/crates";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { firstWall } from "../src/game/sim/track";
import { trapAt } from "../src/game/sim/traps";
import { type Commands, createCommands } from "../src/game/sim/types";
import { StateReader, StateWriter } from "../src/online/wire";
import { hold, track, TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const gas = createCommands();
const [ROW] = track.rows;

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
      for (const b of t.branches) expect(at > b.from - 10 && at < b.to + 25, id).toBe(false);
      for (const s of t.strips) if (s.path === "main") expect(at > s.from - 8 && at < s.to + 8, id).toBe(false);
      for (let d = 4; d <= 1.5 * top; d += 4) {
        const eye = t.main.at(at - d);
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
      lane.sim.crates.update([]);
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
      lane.sim.crates.update([]);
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
    lane.sim.crates.update([]);
    expect(lane.crates.filter((c) => c.wait > 0)).toHaveLength(1);
    lane.sim.crates.update([]);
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
    expect(racer.race.pickups).toEqual([]);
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
      Object.assign(racer.car, p);
      lane.sim.crates.update([]);
      racer.from.x = p.x;
      racer.from.y = p.y;
      Object.assign(racer.car, track.main.offsetPoint(ROW.at, ROW.spots[2].offset));
      lane.sim.crates.update([]);
      return racer.fighter.item !== null;
    };
    expect(back()).toBe(false);
    racer.race.pickups = [];
    expect(back()).toBe(true);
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
      a.race.pickups = [];
      for (const c of lane.crates) c.wait = 0;
      lane.sim.crates.update([]);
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
    expect(copy.cars[0].race.pickups).toEqual([ROW.id]);
    lane.sim.restart();
    expect(lane.crates.every((c) => c.wait === 0 && c.turn === 0)).toBe(true);
    expect(lane.cars[0]).toMatchObject({ race: { pickups: [], frenzied: false }, fighter: { item: null, frenzy: 0 } });
  });
});

describe("шансы", () => {
  const ROLLS = 100_000;

  it.each([1, 2, 3, 4])("место %i: 100 000 розыгрышей ложатся в таблицу до половины процента", (place) => {
    const row = CHANCES[place - 1];
    expect(ITEM_IDS.reduce((sum, id) => sum + row[id], 0)).toBe(100);
    const count = Object.fromEntries(ITEM_IDS.map((id) => [id, 0])) as Record<ItemId, number>;
    for (let i = 0; i < ROLLS; i++) count[dropFor({ place, whole: false, frenzied: false }, lot(2026, 2, i % 3, i % 4, i))] += 1;
    for (const id of ITEM_IDS) expect(Math.abs((count[id] / ROLLS) * 100 - row[id]), `${id}: ${count[id]}`).toBeLessThan(0.5);
    if (place === 1) expect(count.frenzy).toBe(0);
  });

  it("таблица из файла: лидеру чаще защита, последнему нитро, перехватчик и «Шаленство»", () => {
    expect(CHANCES[0]).toEqual({ shield: 25, repair: 25, impulse: 28, emp: 12, nitro: 8, interceptor: 2, frenzy: 0 });
    expect(CHANCES[3]).toEqual({ shield: 8, repair: 8, impulse: 6, emp: 6, nitro: 30, interceptor: 28, frenzy: 14 });
  });

  it("полная броня меняет ремкомплект на импульс, второе «Шаленство» за гонку — на нитро", () => {
    for (let i = 0; i < 2000; i++) {
      const chance = i / 2000;
      for (const place of [1, 2, 3, 4]) {
        const plain = dropFor({ place, whole: false, frenzied: false }, chance);
        expect(dropFor({ place, whole: true, frenzied: false }, chance)).toBe(plain === "repair" ? "impulse" : plain);
        expect(dropFor({ place, whole: false, frenzied: true }, chance)).toBe(plain === "frenzy" ? "nitro" : plain);
      }
    }
  });

  it("«Шаленство» выдаётся машине один раз за гонку, даже если его выбросили", () => {
    const lane = new Lane([{ at: ROW.at, offset: ROW.spots[1].offset }, ...[0, 1, 2].map((i) => ({ at: ROW.at + 40 + 8 * i, offset: 6 }))]);
    const [racer] = lane.cars;
    const got: ItemId[] = [];
    for (let i = 0; i < 400; i++) {
      racer.race.pickups = [];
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
    expect(a.events).toContainEqual({ type: "swapped", from: "frenzy", item: "nitro" });
    a.fighter.item = null;
    a.fighter.frenzy = 2;
    lane.step();
    expect(a.fighter.frenzy).toBeGreaterThan(1.9);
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
