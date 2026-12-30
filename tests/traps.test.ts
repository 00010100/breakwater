import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { seeded } from "../src/game/ai/random";
import { SHERSHEN } from "../src/game/content/cars";
import { COMBAT, type RearDef, ROCKET, TRAPS } from "../src/game/content/weapons";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { locate, MAIN, pathOf } from "../src/game/sim/track";
import { layTrap, narrowest, type Trap, trapAt } from "../src/game/sim/traps";
import { createCommands } from "../src/game/sim/types";
import { tuneTrap } from "../src/game/content/upgrades";
import { launchAt } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { StateReader, StateWriter } from "../src/online/wire";
import { hold, Shooting, track } from "./helpers";

beforeAll(loadPhysics);

const { oil, mine } = TRAPS;
const { width } = COMBAT.passage;
let nextId = 1;

/** Бросить ловушку в точку пути. Возвращает всё, что теперь лежит на дороге: на занятом месте новой нет. */
function lay(traps: Trap[], def: RearDef, path: string, s: number, offset: number): Trap[] {
  const at = pathOf(track, path).offsetPoint(s, offset);
  const trap = layTrap(track, traps, { id: nextId++, def, owner: "x", ...at });
  return trap ? [...traps, trap] : traps;
}

describe("проезд между ловушками", () => {
  it("одиночная мина на узкой ветке сдвигается к краю и оставляет проезд", () => {
    // Самое узкое место трассы: короткая ветка, 9 м.
    const [trap] = lay([], mine, MAIN, 430, 0);
    expect(track.main.at(430).halfWidth).toBeCloseTo(4.5, 1);
    const { offset } = locate(track, trap.x, trap.y);
    expect(Math.abs(offset)).toBeGreaterThan(0.02);
    expect(narrowest(track, [trap])).toBeGreaterThanOrEqual(width);
  });

  it("на широкой дороге ловушка остаётся там, где её бросили", () => {
    for (const [def, offset] of [
      [mine, 2],
      [oil, -4],
    ] as const) {
      const [trap] = lay([], def, MAIN, 60, offset);
      expect(locate(track, trap.x, trap.y).offset).toBeCloseTo(offset, 1);
    }
  });

  it("ловушка не падает за борт", () => {
    for (const side of [-1, 1]) {
      const [trap] = lay([], oil, MAIN, 60, side * 12);
      const { offset } = locate(track, trap.x, trap.y);
      expect(Math.sign(offset)).toBe(side);
      expect(Math.abs(offset) + oil.width / 2).toBeLessThan(track.main.at(60).halfWidth);
    }
  });

  it.each([
    ["короткая ветка", MAIN, 380, 470],
    ["длинная ветка", "long", 0, 150],
    ["развилка и слияние", MAIN, 340, 520],
    ["вся трасса", MAIN, 0, 700],
  ])("%s: сколько ни бросай, проезд шире самой широкой машины остаётся", (_, path, from, to) => {
    const random = seeded(from + to);
    let traps: Trap[] = [];
    let refused = 0;
    for (let i = 0; i < 250; i++) {
      const def = random() < 0.5 ? oil : mine;
      const s = from + random() * (to - from);
      const before = traps.length;
      traps = lay(traps, def, path, s, (random() - 0.5) * 14);
      if (traps.length === before) refused += 1;
      expect(narrowest(track, traps)).toBeGreaterThanOrEqual(width);
    }
    // Ловушки остаются до конца гонки, поэтому однажды места не хватает.
    expect(traps.length).toBeGreaterThan(8);
    expect(refused).toBeGreaterThan(0);
  });

  it("по этому проезду действительно можно проехать целым", () => {
    // Три соперника заминировали самое узкое место, машина идёт по свободной стороне.
    const sim = new Simulation(track, [
      {
        id: "me",
        def: SHERSHEN,
        grid: { at: 360, offset: 0 },
        loadout: { front: ROCKET, rear: oil },
      },
    ]);
    let traps: Trap[] = [];
    for (const [s, offset] of [
      [412, 0.4],
      [425, -1],
      [434, 1.5],
    ]) {
      traps = lay(traps, mine, MAIN, s, offset);
    }
    expect(traps.length).toBeGreaterThanOrEqual(2);
    for (const t of traps) t.age = 1;
    sim.arsenal.traps = traps;
    const side = -Math.sign(locate(track, traps[0].x, traps[0].y).offset);
    const line = (_: string, s: number) => (s > 385 && s < 450 ? side * 3 : 0);
    const driver = new Driver(track, SHERSHEN, { line, pace: 0.6 });
    const cmd = createCommands();
    const [racer] = sim.racers;
    while (racer.location.progress < 460 && sim.time < 20) {
      driver.drive(racer.car, racer.location, cmd);
      sim.step([cmd]);
    }
    expect(racer.location.progress).toBeGreaterThan(459);
    expect(racer.fighter.armour).toBe(100);
  });
});

describe("ловушки до конца гонки", () => {
  const drop = { ...hold, trap: true };
  const gas = createCommands();
  const oiled = (events: readonly { type: string }[]) => events.filter((e) => e.type === "hurt" && (e as { cause?: string }).cause === "oil").length;

  /** Чужое пятно на метре 60 прямой Терминала и машина, которая едет круг за кругом. */
  const laps = (patches: readonly number[], prepare: (car: Shooting["cars"][number]) => void = () => undefined, owner = "car1") => {
    const range = new Shooting([{ at: -14 }, { at: 300 }], track);
    const { sim, cars } = range;
    sim.arsenal.traps.push(...patches.map((s, i) => trapAt(track, { id: 100 + i, def: oil, owner, ...track.main.offsetPoint(s, 0) })));
    const [racer] = cars;
    // Соперник стоит на обочине дороги и никому не мешает.
    const driver = new Driver(track, SHERSHEN, { line: () => 0, pace: 0.6 });
    const cmd = createCommands();
    const hits: number[] = [];
    while (racer.race.laps.length < 3 && sim.time < 160) {
      driver.drive(racer.car, racer.location, cmd);
      prepare(racer);
      range.step(cmd);
      if (oiled(racer.events) > 0) hits.push(racer.race.lap);
    }
    return { hits, traps: sim.arsenal.traps.length };
  };

  it("пятно первого круга работает и на втором, и на третьем, по разу за проезд", () => {
    expect(laps([60])).toEqual({ hits: [1, 2, 3], traps: 1 });
  });

  it("наложенные пятна снимают скорость один раз", () => {
    expect(laps([60, 63, 66]).hits).toEqual([1, 2, 3]);
  });

  it("своё пятно хозяина не трогает ни на одном круге", () => {
    expect(laps([60], undefined, "car0").hits).toEqual([]);
  });

  it("на прямой при 100 км/ч сразу остаётся около 82", () => {
    const range = new Shooting([{ at: 100 }, { at: 400 }]);
    const [{ car }] = range.cars;
    range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 9, def: oil, owner: "car1", x: car.x + 12, y: car.y }));
    launchAt(range.cars[0], 100 / 3.6);
    let before = 0;
    range.until(() => {
      const hit = oiled(range.cars[0].events) > 0;
      if (!hit) before = localVelocity(car).forward * 3.6;
      return hit;
    }, 3, gas);
    expect(before).toBeGreaterThan(99);
    expect(localVelocity(range.cars[0].car).forward * 3.6).toBeCloseTo(before * 0.82, 0);
    expect(localVelocity(range.cars[0].car).forward * 3.6).toBeGreaterThan(80);
    expect(localVelocity(range.cars[0].car).forward * 3.6).toBeLessThan(84);
  });

  it("щит гасит заезд, а внутри того же пятна оно уже не действует", () => {
    const range = new Shooting([{ at: 100 }, { at: 400 }]);
    const [racer] = range.cars;
    racer.fighter.shield = 3;
    range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 9, def: oil, owner: "car1", x: racer.car.x, y: racer.car.y }));
    const log = range.until(() => false, 5);
    expect(log[0].filter((e) => e.type === "hurt")).toEqual([expect.objectContaining({ cause: "oil", result: "blocked" })]);
    expect(racer.fighter.slide).toBe(0);
  });

  it("нетронутая мина переживает два круга и взрывается на третьем", () => {
    const range = new Shooting([{ at: 100 }, { at: 400 }]);
    const [racer] = range.cars;
    const bomb = trapAt(range.sim.track, { id: 9, def: mine, owner: "car1", x: racer.car.x + 30, y: racer.car.y });
    range.sim.arsenal.traps.push(bomb);
    range.until(() => false, 90);
    expect(range.sim.arsenal.traps).toEqual([bomb]);
    launchAt(racer, 25);
    const log = range.until(() => range.sim.arsenal.traps.length === 0, 3, gas);
    expect(log[0]).toContainEqual(expect.objectContaining({ type: "hurt", cause: "mine", damage: 45 }));
  });

  it("реванш начинается на чистой трассе", () => {
    const range = new Shooting([{ at: 100 }, { at: 400 }]);
    range.step(drop);
    range.step({ ...hold, fire: true });
    expect(range.sim.arsenal.traps).toHaveLength(1);
    range.sim.restart();
    expect([range.sim.arsenal.traps, range.sim.arsenal.rockets, range.sim.events]).toEqual([[], [], []]);
  });

  it("снимок передаёт ловушки точно, вместе с формой и направлением", () => {
    const range = new Shooting([{ at: 100, trap: "mine" }, { at: 400 }]);
    range.step(drop, drop);
    range.until(() => false, 0.3);
    const io = new StateWriter();
    range.sim.sync(io);
    const copy = new Shooting([{ at: 100, trap: "mine" }, { at: 400 }]);
    const [a, b] = range.sim.arsenal.traps;
    copy.sim.sync(new StateReader(io.done()));
    copy.sim.arsenal.traps.forEach((t, i) => {
      const from = [a, b][i];
      expect(t).toMatchObject({ id: from.id, owner: from.owner, def: from.def, halfWidth: from.halfWidth });
      expect([t.x, t.y, t.heading, t.age].map((v) => v.toFixed(2))).toEqual([from.x, from.y, from.heading, from.age].map((v) => v.toFixed(2)));
    });
    expect(copy.sim.arsenal.traps).toHaveLength(2);
  });
});

describe("куда ловушку не поставить", () => {
  const drop = { ...hold, trap: true };

  it("нет места: отказ до списания заряда и перезарядки", () => {
    // Узкая ветка, 9 м: между двумя минами ровно один проезд, и широкое пятно закрыло бы его.
    const range = new Shooting([{ at: 432 }], track);
    const [racer] = range.cars;
    racer.fighter.loadout = { ...racer.fighter.loadout, rear: tuneTrap("oil", { level: 3, alt: true }) };
    const { traps } = range.sim.arsenal;
    for (const offset of [-3.27, 3.27]) traps.push(trapAt(track, { id: 50 + offset, def: mine, owner: "car0", ...track.main.offsetPoint(428, offset) }));
    racer.fighter.energy = 2;
    range.step(drop);
    expect(racer.events).toContainEqual({ type: "denied", slot: "rear", reason: "room" });
    expect(racer.fighter).toMatchObject({ energy: 2, cooldown: { rear: 0 } });
    expect(range.sim.arsenal.traps).toHaveLength(2);
    expect(narrowest(track, range.sim.arsenal.traps)).toBeGreaterThanOrEqual(width);
  });

  it("на решётке до первого старта, а после первого круга можно", () => {
    const range = new Shooting([{ at: -8 }], track);
    const [racer] = range.cars;
    range.step(drop);
    expect(racer.events).toContainEqual({ type: "denied", slot: "rear", reason: "room" });
    racer.race.lap = 1;
    range.step(drop);
    expect(range.sim.arsenal.traps).toHaveLength(1);
  });

  it("в точку, куда сейчас вернут чужую машину", () => {
    const range = new Shooting([{ at: 100 }, { at: 94 }]);
    const [, lost] = range.cars;
    const { x, y } = lost.car;
    expect(lost.returnPoint).toBeNull();
    range.step(hold, { ...hold, reset: true });
    expect(lost.returnPoint).toMatchObject({ x: expect.closeTo(x, 0), y: expect.closeTo(y, 0) });
    range.step(drop);
    const [patch] = range.sim.arsenal.traps;
    if (patch) expect(Math.hypot(patch.x - x, patch.y - y)).toBeGreaterThan(oil.length / 2 + 2);
    else expect(range.cars[0].events).toContainEqual({ type: "denied", slot: "rear", reason: "room" });
  });

  it("возврат не ставит машину в чужое масло или на мину: место рядом или позади", () => {
    const range = new Shooting([{ at: 100 }, { at: 400 }]);
    const [racer] = range.cars;
    const { x, y } = racer.car;
    for (const [i, def] of [oil, mine].entries()) range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 20 + i, def, owner: "car1", x: x - 4 * i, y: y + 2 * i }));
    range.step({ ...hold, reset: true });
    expect(racer.car.x).toBeLessThanOrEqual(x + 0.01);
    for (const t of range.sim.arsenal.traps) expect(Math.hypot(t.x - racer.car.x, t.y - racer.car.y)).toBeGreaterThanOrEqual(6 - 1e-6);
    // Со своими ловушками вокруг возврат обычный.
    const own = new Shooting([{ at: 100 }]);
    own.sim.arsenal.traps.push(trapAt(own.sim.track, { id: 1, def: oil, owner: "car0", x, y }));
    own.step({ ...hold, reset: true });
    expect(own.cars[0].car.x).toBeCloseTo(x, 1);
  });
});
