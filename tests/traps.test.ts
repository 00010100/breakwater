import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { seeded } from "../src/game/ai/random";
import { CARS, SHERSHEN, WIDEST } from "../src/game/content/cars";
import { COMBAT, type RearDef, ROCKET, TRAPS } from "../src/game/content/weapons";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { firstWall, locate, MAIN, pathOf } from "../src/game/sim/track";
import { behind, layTrap, narrowest, type Trap, trapAt } from "../src/game/sim/traps";
import { type Commands, createCommands } from "../src/game/sim/types";
import { tuneTrap } from "../src/game/content/upgrades";
import { launchAt } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { StateReader, StateWriter } from "../src/online/wire";
import { dropper, flying, hold, Shooting, type Spot, track, TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const { oil, mine } = TRAPS;
const { width } = COMBAT.passage;
let nextId = 1;

/** Бросить ловушку в точку пути. Возвращает всё, что теперь лежит на дороге: на занятом месте новой нет. */
function lay(traps: Trap[], def: RearDef, path: string, s: number, offset: number): Trap[] {
  const road = pathOf(track, path).at(s);
  const trap = layTrap(track, traps, dropper(def, pathOf(track, path).offsetPoint(s, offset), Math.atan2(road.tx, road.ty)), { id: nextId++, def, owner: "x" });
  return trap === "room" ? traps : [...traps, trap];
}

/** Углы пятна масла. */
const corners = ({ x, y, heading, def }: Trap) => {
  if (def.kind !== "oil") return [{ x, y }];
  const [fx, fy, w, l] = [Math.sin(heading), Math.cos(heading), def.width / 2, def.length / 2];
  return [-1, 1].flatMap((i) => [-1, 1].map((j) => ({ x: x + fy * w * i + fx * l * j, y: y - fx * w * i + fy * l * j })));
};

describe("проезд между ловушками", () => {
  it("ловушка остаётся ровно там, где её бросили, и с узкой ветки тоже", () => {
    for (const [def, s, offset] of [
      [mine, 60, 2],
      [oil, 60, -4],
      [mine, 430, 1.2],
      [oil, 430, -2],
    ] as const) {
      const [trap] = lay([], def, MAIN, s, offset);
      expect(locate(track, trap.x, trap.y).offset).toBeCloseTo(offset, 1);
      expect(narrowest(track, [trap])).toBeGreaterThanOrEqual(width);
    }
  });

  it("закрыла бы проезд — отказ, а не другое место", () => {
    // Самое узкое место трассы, 9 м: пятно в 4,8 м посередине не оставляет проезда ни с одной стороны.
    const wide = tuneTrap("oil", { level: 3, alt: true });
    expect(track.main.at(430).halfWidth).toBeCloseTo(4.5, 1);
    expect(lay([], wide, MAIN, 430, 0)).toEqual([]);
    expect(lay([], wide, MAIN, 430, 1.9)).toHaveLength(1);
  });

  it("у борта пятно отодвигается ровно настолько, чтобы не уйти в стену", () => {
    for (const side of [-1, 1]) {
      const { halfWidth } = track.main.at(60);
      const [trap] = lay([], oil, MAIN, 60, side * (halfWidth - 1));
      const { offset } = locate(track, trap.x, trap.y);
      expect(Math.sign(offset)).toBe(side);
      expect(halfWidth - Math.abs(offset)).toBeCloseTo(oil.width / 2, 1);
      expect(corners(trap).every((c) => firstWall(track, trap, c) === null)).toBe(true);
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
      [420, 1.2],
      [436, 1.5],
    ]) {
      traps = lay(traps, mine, MAIN, s, offset);
    }
    expect(traps.length).toBeGreaterThanOrEqual(2);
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

describe("ловушка у самого бампера", () => {
  const gas = createCommands();
  const drop: Commands = { ...gas, trap: true };
  const LENGTH = SHERSHEN.length;

  /** Двое на прямой: второй в gap метрах за бампером первого и на aside метров сбоку. Скорости в км/ч. */
  const tail = ({ gap, kmh, chase = kmh, aside = 0, trap, bodies = [SHERSHEN, SHERSHEN] }: { gap: number; kmh: number; chase?: number; aside?: number; trap: "mine" | "oil"; bodies?: readonly [Spot["def"], Spot["def"]] }) => {
    const [front, rear] = bodies.map((d) => d ?? SHERSHEN);
    const at = 200;
    const range = new Shooting([{ at, trap, def: front }, { at: at - front.length / 2 - gap - rear.length / 2, offset: aside, def: rear }]);
    launchAt(range.cars[0], kmh / 3.6);
    launchAt(range.cars[1], chase / 3.6);
    range.step(drop, gas);
    return range;
  };
  const hits = (range: Shooting) => range.cars[1].events.filter((e) => e.type === "hurt");

  it.each(["mine", "oil"] as const)("%s ложится точно за задней гранью кузова, у всех машин с одним зазором", (id) => {
    for (const def of CARS) {
      const { car } = new Shooting([{ at: 200, def }]).cars[0];
      const spot = behind({ car, def }, TRAPS[id]);
      const gap = Math.hypot(spot.x - car.x, spot.y - car.y) - def.length / 2;
      expect(gap, def.id).toBeCloseTo(id === "mine" ? 0.35 : 2.55, 6);
    }
  });

  it.each([
    ["mine", 40], ["mine", 90], ["mine", 124],
    ["oil", 40], ["oil", 90], ["oil", 124],
  ] as const)("%s, %i км/ч: преследователь в 0–2 м за бампером попадает сразу или по ходу, со всеми машинами", (trap, kmh) => {
    for (const front of CARS) for (const rear of CARS) for (const gap of [0, 0.25, 0.5, 1, 2]) for (const extra of [-8, 0, 8]) {
      const range = tail({ gap, kmh, chase: kmh + extra, trap, bodies: [front, rear] });
      const name = `${front.id} ← ${rear.id}, ${gap} м, ${extra} км/ч`;
      // Ловушка стоит, а машины едут: дальний бампер доезжает до неё за считаные такты.
      let ticks = 0;
      while (hits(range).length === 0 && ticks < 6) {
        range.step(gas, gas);
        ticks += 1;
      }
      expect(hits(range), name).toHaveLength(1);
      if (gap <= 1) expect(ticks, name).toBe(0);
      expect(range.cars[0].events.filter((e) => e.type === "hurt"), name).toEqual([]);
    }
  });

  it.each(["mine", "oil"] as const)("%s: соседнюю полосу не задевает, а край кузова задевает", (trap) => {
    const caught = (aside: number) => {
      const range = tail({ gap: 0.5, kmh: 90, aside, trap });
      for (let i = 0; i < 40; i++) {
        if (hits(range).length > 0) return true;
        range.step(gas, gas);
      }
      return false;
    };
    for (const side of [-1, 1]) {
      expect(caught(side * (WIDEST + 0.5))).toBe(false);
      expect(caught(side * 1.6)).toBe(true);
    }
  });

  it("задним ходом: на чужую мину сзади наезжают и так", () => {
    const range = new Shooting([{ at: 200, trap: "mine" }, { at: 190 }]);
    range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 9, def: mine, owner: "car0", ...range.sim.track.main.offsetPoint(190 - LENGTH / 2 - 3, 0) }));
    launchAt(range.cars[1], -8);
    const log = range.until(() => hits(range).length > 0, 2, hold, gas);
    expect(log[1]).toContainEqual(expect.objectContaining({ type: "hurt", cause: "mine" }));
  });

  it("машина, на которую мину положили, задета в тот же такт, даже если стоит", () => {
    const range = tail({ gap: 0, kmh: 0, trap: "mine" });
    expect(hits(range)).toEqual([expect.objectContaining({ cause: "mine", damage: 45 })]);
    expect(range.sim.arsenal.traps).toEqual([]);
  });

  it("на очень большой скорости мину между двумя тактами не проскочить", () => {
    const range = new Shooting([{ at: 200, trap: "mine" }, { at: 100 }]);
    const [, racer] = range.cars;
    range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 9, def: mine, owner: "car0", ...range.sim.track.main.offsetPoint(101, 0) }));
    // Восемь метров за такт: середина и до, и после далеко от мины.
    const { x, y } = racer.car;
    const [fx, fy] = [Math.sin(racer.car.heading), Math.cos(racer.car.heading)];
    Object.assign(racer.from, { x: x - fx * 4, y: y - fy * 4 });
    Object.assign(racer.car, { x: x + fx * 6, y: y + fy * 6 });
    range.sim.arsenal.update(1 / 60, []);
    expect(racer.events.some((e) => e.type === "hurt")).toBe(true);
  });

  it("ракета и машина у мины в один миг: мина гасит ракету, взрыв один, урона нет", () => {
    const range = new Shooting([{ at: 200, trap: "mine" }, { at: 195 }, { at: 150 }]);
    const [, close, shooter] = range.cars;
    const { x, y } = close.car;
    range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 9, def: mine, owner: "car0", x: x + 1, y }));
    range.sim.arsenal.rockets.push({ ...flying(shooter), x: x + 1.5, y: y + 0.5 });
    range.step();
    expect(range.sim.events.map((e) => e.type)).toEqual(["intercept"]);
    expect(close.events.filter((e) => e.type === "hurt")).toEqual([]);
    expect([range.sim.arsenal.traps, range.sim.arsenal.rockets]).toEqual([[], []]);
  });

  it("две машины на мине в один миг: взрыв один, урон получают обе", () => {
    const range = new Shooting([{ at: 200, trap: "mine" }, { at: 160, offset: -1.1 }, { at: 160, offset: 1.1 }]);
    range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 9, def: mine, owner: "car0", ...range.sim.track.main.offsetPoint(160, 0) }));
    range.step();
    expect(range.sim.events.filter((e) => e.type === "blast")).toHaveLength(1);
    expect(range.cars.map((r) => r.fighter.armour)).toEqual([100, 55, 55]);
  });

  /** Машина держит поворот: руль и скорость постоянны, потом сбрасывает масло. Рядом — где была её корма на самом деле. */
  const curving = (steer: number) => {
    const range = new Shooting([{ at: 200 }]);
    const [racer] = range.cars;
    launchAt(racer, 60 / 3.6);
    const trail: { x: number; y: number }[] = [];
    const half = LENGTH / 2;
    for (let i = 0; i < 30; i++) {
      const { x, y, heading } = racer.car;
      trail.push({ x: x - Math.sin(heading) * half, y: y - Math.cos(heading) * half });
      range.step(i === 29 ? { ...drop, steer } : { ...gas, steer });
    }
    return { trail, patch: range.sim.arsenal.traps[0], racer };
  };

  it("на дуге пятно тянется по следу кормы, а не по прямой за ней", () => {
    for (const steer of [-0.5, 0.5]) {
      const { trail, patch } = curving(steer);
      // Самая близкая к середине пятна точка настоящего следа.
      const miss = Math.min(...trail.slice(1).map((p, i) => {
        const q = trail[i];
        const [dx, dy] = [p.x - q.x, p.y - q.y];
        const t = Math.max(0, Math.min(1, ((patch.x - q.x) * dx + (patch.y - q.y) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(q.x + dx * t - patch.x, q.y + dy * t - patch.y);
      }));
      expect(miss).toBeLessThan(0.12);
    }
  });

  it("в повороте у борта пятно не проникает сквозь стену ни на одной трассе", () => {
    let laid = 0;
    let refused = 0;
    for (const { track: road } of TRACK_KITS) {
      for (const path of [road.main, ...road.branches.map((b) => b.path)]) {
        for (let s = 3; s < path.length - 3; s += 7) {
          const p = path.at(s);
          for (const side of [-1, 0, 1]) for (const turn of [-0.5, 0, 0.5]) {
            const { x, y } = path.offsetPoint(s, side * (p.halfWidth - 1.1));
            const heading = Math.atan2(p.tx, p.ty) + turn * 0.4;
            const car = { x, y, z: path.ground(s, side * (p.halfWidth - 1.1)).z, vz: 0, air: 0, heading, vx: Math.sin(heading) * 18, vy: Math.cos(heading) * 18, yawRate: turn * 2, steer: turn, throttle: 1, touchingWall: false, scrape: 0 };
            const trap = layTrap(road, [], { car, def: SHERSHEN }, { id: 1, def: oil, owner: "a" });
            if (trap === "room") {
              refused += 1;
              continue;
            }
            laid += 1;
            // Коснуться стены углом можно.
            for (const c of corners(trap)) expect(firstWall(road, trap, { ...c, z: trap.z }) ?? 1, `${s} ${side} ${turn}`).toBeGreaterThan(0.9999);
            expect(Math.hypot(trap.x - x, trap.y - y)).toBeLessThan(LENGTH / 2 + 2.55 + 1.7);
          }
        }
      }
    }
    expect(refused / (laid + refused)).toBeLessThan(0.02);
  });
});
