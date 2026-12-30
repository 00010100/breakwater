import { beforeAll, describe, expect, it } from "vitest";
import { SHERSHEN } from "../src/game/content/cars";
import { type ItemId, ITEMS } from "../src/game/content/items";
import { COMBAT, ROCKET, TRAPS } from "../src/game/content/weapons";
import { launchAt } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { threatsTo } from "../src/game/sim/threats";
import { firstWall } from "../src/game/sim/track";
import { trapAt } from "../src/game/sim/traps";
import { type Commands, createCommands, type SimEvent } from "../src/game/sim/types";
import { StateReader, StateWriter } from "../src/online/wire";
import { flying, track } from "./helpers";

beforeAll(loadPhysics);

const gas = createCommands();
const hold: Commands = { ...gas, brake: true };
const boost: Commands = { ...gas, boost: true };

/** Машины на прямой вдоль причала. Оружие уже разрешено. */
class Range {
  readonly sim: Simulation;
  constructor(at: readonly (number | { at: number; offset: number })[]) {
    this.sim = new Simulation(
      track,
      at.map((p, i) => ({ id: `car${i}`, def: SHERSHEN, grid: typeof p === "number" ? { at: p, offset: 0 } : p, loadout: { front: ROCKET, rear: TRAPS.oil } })),
    );
    this.run(COMBAT.lockSeconds + 0.1, () => hold);
  }
  get cars() {
    return this.sim.racers;
  }
  give(car: number, item: ItemId): void {
    this.cars[car].fighter.item = item;
  }
  step(...commands: Commands[]): void {
    this.sim.step(this.cars.map((_, i) => commands[i] ?? hold));
  }
  run(time: number, commands: (car: number) => Commands): SimEvent[][] {
    const log: SimEvent[][] = this.cars.map(() => []);
    for (let i = 0; i < Math.round(time / SIM_DT); i++) {
      this.sim.step(this.cars.map((_, k) => commands(k)));
      this.cars.forEach((r, k) => log[k].push(...r.events));
    }
    return log;
  }
  speed(car: number): number {
    return Math.hypot(this.cars[car].car.vx, this.cars[car].car.vy);
  }
}

describe("третий слот", () => {
  it("срабатывает один раз, заряд не тратит, пустой слот говорит об этом", () => {
    const range = new Range([10]);
    const [racer] = range.cars;
    range.give(0, "nitro");
    const before = racer.fighter.energy;
    range.step(boost);
    expect(range.sim.events).toContainEqual(expect.objectContaining({ type: "use", by: "car0", item: "nitro" }));
    expect(racer.fighter).toMatchObject({ item: null, energy: before });
    range.step(boost);
    expect(racer.events).toContainEqual({ type: "denied", slot: "item", reason: "empty" });
  });

  it("не зависит от перезарядки и зарядов оружия", () => {
    const range = new Range([10]);
    const [{ fighter }] = range.cars;
    fighter.energy = 1;
    range.step({ ...gas, fire: true });
    expect(fighter.denial("rear")).toBe("energy");
    range.give(0, "shield");
    range.step(boost);
    expect(fighter.shield).toBeGreaterThan(0);
  });

  it("до разрешения оружия не работает и предмет не пропадает", () => {
    const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: 10, offset: 0 } }]);
    const [racer] = sim.racers;
    racer.fighter.item = "shield";
    sim.step([boost]);
    expect(racer.events).toContainEqual({ type: "denied", slot: "item", reason: "locked" });
    expect(racer.fighter.item).toBe("shield");
  });
});

describe("нитро", () => {
  it("+18 % к пределу и +40 % к тяге на 2,6 секунды, потом всё как было", () => {
    const top = (nitro: boolean) => {
      const range = new Range([0]);
      launchAt(range.cars[0], SHERSHEN.maxSpeed);
      if (nitro) range.cars[0].fighter.nitro = 60;
      let best = 0;
      for (let i = 0; i < 180; i++) {
        range.step(gas);
        best = Math.max(best, range.speed(0));
      }
      return best;
    };
    expect(top(true)).toBeGreaterThan(SHERSHEN.maxSpeed * 1.1);
    expect(top(false)).toBeLessThanOrEqual(SHERSHEN.maxSpeed * 1.001);

    const range = new Range([10]);
    range.give(0, "nitro");
    range.step(boost);
    range.run(ITEMS.nitro.seconds - 0.1, () => gas);
    expect(range.cars[0].fighter.push()).toEqual({ thrust: 1.4, top: 1.18 });
    range.run(0.1, () => gas);
    expect(range.cars[0].fighter.push()).toEqual({ thrust: 1, top: 1 });
    expect(ITEMS.nitro.seconds).toBe(2.6);
  });

  it("тормоз и руль не усиливает: опоздал с торможением — проехал дальше", () => {
    const stop = (speed: number) => {
      const range = new Range([5]);
      launchAt(range.cars[0], speed);
      const from = range.cars[0].car.x;
      while (range.speed(0) > 12) range.step(hold);
      return range.cars[0].car.x - from;
    };
    expect(stop(SHERSHEN.maxSpeed * 1.15) - stop(SHERSHEN.maxSpeed)).toBeGreaterThan(5);
  });
});

describe("щит", () => {
  const shielded = () => {
    const range = new Range([{ at: 10, offset: 0 }, { at: 30, offset: 0 }]);
    range.give(1, "shield");
    range.step(hold, { ...hold, boost: true });
    return range;
  };

  it("гасит одну ракету целиком, вторая уже снимает броню", () => {
    const range = shielded();
    const [, target] = range.cars;
    range.step({ ...hold, fire: true });
    const [own, hurt] = range.run(1, () => hold);
    expect(hurt).toContainEqual({ type: "hurt", by: "car0", cause: "rocket", result: "blocked", damage: 0, slowed: 0 });
    expect(own).toContainEqual({ type: "scored", target: "car1", cause: "rocket", result: "blocked", damage: 0, slowed: 0 });
    expect(target.fighter).toMatchObject({ armour: 100, shield: 0 });
    expect(target.takeHit(ROCKET.damage).result).toBe("hit");
    expect(target.fighter.armour).toBe(50);
  });

  it("гасит и масло: ни потери хода, ни скольжения", () => {
    const range = shielded();
    const [, target] = range.cars;
    launchAt(target, 25);
    expect(target.slip(TRAPS.oil, 0, 0.5)).toEqual({ result: "blocked", slowed: 0 });
    expect(range.speed(1)).toBeCloseTo(25, 5);
    expect(target.fighter).toMatchObject({ slide: 0, shield: 0 });
  });

  it("держится три секунды и сам гаснет", () => {
    const range = shielded();
    const [, { fighter }] = range.cars;
    range.run(ITEMS.shield.seconds - 0.05, () => hold);
    expect(fighter.shield).toBeGreaterThan(0);
    range.run(0.1, () => hold);
    expect(fighter.shield).toBe(0);
  });

  it("под защитой после пробоя не тратится", () => {
    const range = shielded();
    const [, target] = range.cars;
    target.fighter.shield = 0;
    expect(target.takeHit(500).result).toBe("breach");
    target.fighter.shield = 3;
    expect(target.takeHit(50).result).toBe("immune");
    expect(target.fighter.shield).toBe(3);
  });
});

describe("ремкомплект", () => {
  const kit = (armour: number) => {
    const range = new Range([10]);
    const [racer] = range.cars;
    racer.fighter.armour = armour;
    range.give(0, "repair");
    range.step(boost);
    return { fighter: racer.fighter, events: [...racer.events] };
  };

  it("+25 брони, но не выше полной", () => {
    expect(kit(40).fighter.armour).toBe(65);
    const { fighter, events } = kit(90);
    expect(fighter.armour).toBe(100);
    expect(events).toContainEqual({ type: "patched", armour: 10 });
  });

  it("с полной бронёй и во время пробоя не срабатывает и остаётся в слоте", () => {
    const { fighter, events } = kit(100);
    expect(events).toContainEqual({ type: "denied", slot: "item", reason: "full" });
    expect(fighter.item).toBe("repair");

    const range = new Range([10]);
    const [racer] = range.cars;
    range.give(0, "repair");
    racer.takeHit(100);
    range.step(boost);
    expect(racer.events).toContainEqual({ type: "denied", slot: "item", reason: "breach" });
    expect(racer.fighter).toMatchObject({ item: "repair", armour: 0 });
  });
});

describe("перехватчик", () => {
  /** Стрелок и цель на прямой, оба на ходу. dodge — цель уходит вбок сразу после пуска. */
  const chase = (gap: number, dodge = false, offset = 0) => {
    const range = new Range([{ at: 10, offset: 0 }, { at: 10 + gap, offset }]);
    for (const r of range.cars) launchAt(r, 25);
    range.give(0, "interceptor");
    range.sim.arsenal.aim();
    range.step(boost, gas);
    const fired = range.sim.arsenal.rockets.length === 1;
    const threats = threatsTo(range.sim, range.cars[1]);
    const [own, hurt] = range.run(1.6, (i) => (i === 1 && dodge ? { ...gas, steer: 0.5 } : gas));
    return { range, fired, threats, own, hurt: hurt.filter((e) => e.type === "hurt") };
  };

  it("догоняет цель, которая сменила линию, и снимает 40", () => {
    for (const dodge of [false, true]) {
      const { range, hurt } = chase(20, dodge);
      expect(hurt).toEqual([{ type: "hurt", by: "car0", cause: "interceptor", result: "hit", damage: 40, slowed: expect.any(Number) }]);
      expect(range.cars[1].fighter.armour).toBe(60);
    }
  });

  it("цель предупреждена с самого пуска, остальным он не грозит", () => {
    const { threats, range } = chase(20);
    expect(threats.filter((t) => t.flying)).toHaveLength(1);
    expect(threatsTo(range.sim, range.cars[0])).toEqual([]);
  });

  it("цель позади не нужна для пуска: ракета уходит вперёд, слот свободен", () => {
    const { range, fired, hurt } = chase(-20);
    expect(fired).toBe(true);
    expect(range.cars[0].fighter.item).toBeNull();
    expect(hurt).toEqual([]);
  });

  it("за стеной цели нет, а доворот ограничен: за крутой поворот он не долетает", () => {
    // Прямая вдоль причала и выход из шпильки разделены бортами.
    const range = new Range([{ at: 100, offset: 0 }, { at: 176, offset: 0 }]);
    const [shooter, target] = range.cars;
    const heading = Math.atan2(target.car.x - shooter.car.x, target.car.y - shooter.car.y);
    range.give(0, "interceptor");
    shooter.car.heading = heading;
    range.sim.arsenal.aim();
    expect(shooter.mark).toBeNull();
    // Даже выпущенный заранее, он упрётся в борт.
    range.sim.arsenal.rockets.push({ ...flying(shooter, target), heading: Math.PI / 2 });
    const [, hurt] = range.run(1.6, () => hold);
    expect(hurt.filter((e) => e.type === "hurt")).toEqual([]);
  });

  it("за секунду доворачивает не больше 42 градусов", () => {
    const range = new Range([{ at: 10, offset: -4 }, { at: 30, offset: 5 }]);
    range.give(0, "interceptor");
    range.step(boost, hold);
    const [rocket] = range.sim.arsenal.rockets;
    const before = rocket.heading;
    range.step(hold, hold);
    expect(Math.abs(rocket.heading - before)).toBeCloseTo((42 * Math.PI) / 180 / 60, 5);
  });

  it("щит его гасит", () => {
    const range = new Range([{ at: 10, offset: 0 }, { at: 30, offset: 0 }]);
    range.give(0, "interceptor");
    range.cars[1].fighter.shield = 3;
    range.sim.arsenal.aim();
    range.step(boost, hold);
    const [, hurt] = range.run(1.2, () => hold);
    expect(hurt).toContainEqual(expect.objectContaining({ type: "hurt", cause: "interceptor", result: "blocked" }));
    expect(range.cars[1].fighter.armour).toBe(100);
  });
});

describe("ЭМИ", () => {
  const WARN = Math.round(ITEMS.emp.warn / SIM_DT);
  /** Автор на метре 40 и трое соперников: рядом, впереди и далеко за поворотом. Разряд уже прошёл. */
  const pulse = (prepare: (range: Range) => void = () => undefined, speed = 25) => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 48, offset: 4 }, { at: 80, offset: 0 }, { at: 400, offset: 0 }]);
    for (const r of range.cars) launchAt(r, speed);
    range.give(0, "emp");
    prepare(range);
    range.step(boost, gas, gas, gas);
    const log = range.run((WARN - 1) * SIM_DT, () => gas);
    return { range, log };
  };

  it("0,45 с только предупреждает, потом бьёт всех соперников на трассе, а автора не трогает", () => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 80, offset: 0 }, { at: 400, offset: 0 }]);
    range.give(0, "emp");
    range.step(boost);
    range.run((WARN - 2) * SIM_DT, () => hold);
    expect(range.cars.map((r) => r.fighter.emp)).toEqual([0, 0, 0]);
    expect(range.sim.arsenal.charges).toHaveLength(1);
    range.step();
    expect(range.cars.map((r) => r.fighter.emp > 0)).toEqual([false, true, true]);
    expect(range.cars[0].events).toContainEqual({ type: "discharged", hits: 2, of: 2 });
    expect(range.sim.arsenal.charges).toEqual([]);
  });

  it("минус 15 % хода сразу, предел и тяга 80 % на 1,6 с, оружие молчит секунду, а третий слот работает", () => {
    const { range, log } = pulse((r) => r.give(1, "nitro"));
    const victim = range.cars[1];
    expect(log[1]).toContainEqual({ type: "hurt", by: "car0", cause: "emp", result: "hit", damage: 0, slowed: expect.closeTo(0.15, 3) });
    expect(range.speed(1)).toBeLessThan(range.speed(0) * 0.88);
    const push = victim.fighter.push();
    expect(push.thrust).toBeCloseTo(0.8, 6);
    expect(push.top).toBeCloseTo(0.8, 6);
    expect([victim.fighter.denial("front"), victim.fighter.denial("rear")]).toEqual(["jammed", "jammed"]);
    expect(range.cars[0].fighter.denial("front")).toBeNull();
    range.step(hold, { ...gas, boost: true });
    expect(victim.fighter.nitro).toBeGreaterThan(0);
    range.run(ITEMS.emp.lock, () => gas);
    expect(victim.fighter.denial("front")).toBeNull();
    expect(victim.fighter.emp).toBeGreaterThan(0.5);
    range.run(ITEMS.emp.seconds - ITEMS.emp.lock, () => gas);
    expect(victim.fighter.emp).toBe(0);
  });

  it("щит гасит разряд целиком, «Шаленство» его не чувствует, финишировавшие не в счёт", () => {
    const { range } = pulse(({ cars }) => {
      cars[1].fighter.shield = 3;
      cars[2].fighter.frenzy = 3;
      cars[3].race.finish = 1;
    });
    const [author, shielded, raging, done] = range.cars;
    expect(shielded.fighter).toMatchObject({ emp: 0, jam: 0, shield: 0 });
    expect(shielded.fighter.grounded).toBeCloseTo(4, 1);
    expect(raging.fighter).toMatchObject({ emp: 0, jam: 0 });
    expect(done.fighter.emp).toBe(0);
    expect(author.events).toContainEqual({ type: "discharged", hits: 0, of: 2 });
  });

  it("щит, включённый по предупреждению, успевает", () => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 80, offset: 0 }]);
    range.give(0, "emp");
    range.give(1, "shield");
    range.step(boost);
    range.run(0.3, () => hold);
    range.step(hold, { ...hold, boost: true });
    range.run(0.2, () => hold);
    expect(range.cars[1].fighter).toMatchObject({ emp: 0, shield: 0 });
  });

  it("четыре секунды новый разряд не действует и прежний не продлевает", () => {
    const { range } = pulse();
    const { fighter } = range.cars[1];
    const again = (wait: number) => {
      range.run(wait, () => gas);
      const left = fighter.emp;
      range.give(0, "emp");
      range.step(boost, gas, gas, gas);
      const log = range.run((WARN - 1) * SIM_DT, () => gas);
      return { left, now: fighter.emp, result: log[1].flatMap((e) => (e.type === "hurt" ? [e.result] : [])) };
    };
    const soon = again(0.3);
    expect(soon.result).toEqual(["immune"]);
    expect(soon.now).toBeLessThan(soon.left);
    expect(again(4).result).toEqual(["hit"]);
  });

  it("два разряда в один такт: каждый закрыт от своего, чужой действует один раз", () => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 80, offset: 0 }, { at: 120, offset: 0 }]);
    for (const r of range.cars) launchAt(r, 25);
    range.give(0, "emp");
    range.give(1, "emp");
    range.step(boost, boost, gas);
    range.run((WARN - 2) * SIM_DT, () => gas);
    const before = range.speed(2);
    range.step(gas, gas, gas);
    expect(range.cars.map((r) => r.fighter.emp > 0)).toEqual([true, true, true]);
    expect(range.speed(2) / before).toBeCloseTo(0.85, 2);
    for (const r of range.cars.slice(0, 2)) expect(r.events).toContainEqual({ type: "discharged", hits: 2, of: 2 });
  });

  it("автор финишировал раньше разряда: разряда нет", () => {
    const { range } = pulse(({ cars }) => void (cars[0].race.finish = null));
    expect(range.cars[1].fighter.emp).toBeGreaterThan(0);
    const other = new Range([{ at: 40, offset: 0 }, { at: 80, offset: 0 }]);
    other.give(0, "emp");
    other.step(boost);
    other.cars[0].race.finish = 1;
    other.run(1, () => hold);
    expect(other.cars[1].fighter.emp).toBe(0);
  });
});

describe("волна", () => {
  /** Автор на метре 40, остальные — где сказано. Все едут 20 м/с. */
  const wave = (spots: readonly { at: number; offset: number }[], prepare: (range: Range) => void = () => undefined) => {
    const range = new Range([{ at: 40, offset: 0 }, ...spots]);
    for (const r of range.cars) launchAt(r, 20);
    prepare(range);
    const start = range.cars.map((r) => ({ ...r.car }));
    range.give(0, "impulse");
    // Без газа, чтобы видеть только саму волну.
    range.step(boost, ...spots.map(() => gas));
    return { range, start, events: range.cars.map((r) => [...r.events]), local: range.cars.map((r) => localVelocity(r.car)) };
  };

  it("ближе 4 м — минус 22 % хода и 4,5 м/с вбок, дальше слабеет, за 10 м её нет", () => {
    const at = (offset: number) => {
      const { local, events } = wave([{ at: 40, offset }]);
      return { ...local[1], hit: events[1].some((e) => e.type === "hurt") };
    };
    const near = at(3.5);
    expect(near.forward).toBeCloseTo(20 * 0.78, 0);
    expect(near.lateral).toBeGreaterThan(4);
    expect(near.lateral).toBeLessThan(4.6);
    const { local } = wave([{ at: 47, offset: 0 }]);
    expect(local[1].forward).toBeCloseTo(20 * (1 - 0.22 / 2), 0);
    expect(Math.abs(local[1].lateral)).toBeGreaterThan(1.9);
    expect(Math.abs(local[1].lateral)).toBeLessThan(2.4);
    expect(wave([{ at: 51, offset: 0 }]).events[1].some((e) => e.type === "hurt")).toBe(false);
  });

  it("машину впереди сносит вбок и не ускоряет, преследователя тормозит, урона и разворота нет", () => {
    const { range, start, local } = wave([{ at: 45.5, offset: 0.3 }, { at: 34.5, offset: -0.3 }]);
    expect(local[1].forward).toBeLessThan(18);
    expect(local[1].lateral).toBeGreaterThan(3);
    expect(local[2].forward).toBeLessThan(18);
    expect(local[2].lateral).toBeLessThan(-3);
    expect(range.cars.map((r) => r.fighter.armour)).toEqual([100, 100, 100]);
    range.run(0.6, () => gas);
    for (const r of range.cars) expect(Math.abs(r.car.heading - start[0].heading)).toBeLessThan(0.05);
  });

  it("сквозь стену не проходит", () => {
    const range = new Range([{ at: 424, offset: 0 }, { at: 472, offset: 0 }]);
    const [a, b] = range.cars;
    // Две ветки разделяет один борт: соперник ближе 10 м, но за ним.
    const wall = firstWall(track, a.car, b.car)!;
    const [from, to] = [{ ...a.car }, { ...b.car }];
    const point = (t: number) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    Object.assign(a.car, point(wall - 2 / length));
    Object.assign(b.car, point(wall + 6 / length));
    expect(Math.hypot(b.car.x - a.car.x, b.car.y - a.car.y)).toBeLessThan(10);
    range.give(0, "impulse");
    range.step(boost);
    expect(b.events.filter((e) => e.type === "hurt")).toEqual([]);
  });

  it("щит её гасит", () => {
    const { range, events, local } = wave([{ at: 40, offset: 4 }], ({ cars }) => void (cars[1].fighter.shield = 3));
    expect(events[1]).toContainEqual(expect.objectContaining({ type: "hurt", cause: "impulse", result: "blocked" }));
    expect(Math.abs(local[1].lateral)).toBeLessThan(0.1);
    expect(range.cars[1].fighter.shield).toBe(0);
  });

  it("сбивает чужие ракеты в радиусе, а свои, мины и масло оставляет", () => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 20, offset: 0 }]);
    const [author, shooter] = range.cars;
    const { x, y } = author.car;
    const rocket = (owner: typeof author, id: number, dx: number) => ({ ...flying(owner), id, x: x + dx, y });
    range.sim.arsenal.rockets.push(rocket(shooter, 1, -8), rocket(shooter, 2, -14), rocket(author, 3, 3));
    range.sim.arsenal.traps.push(trapAt(track, { id: 9, def: TRAPS.mine, owner: "car1", x: x + 6, y }), trapAt(track, { id: 10, def: TRAPS.oil, owner: "car1", x: x + 7, y: y + 2 }));
    range.give(0, "impulse");
    range.step({ ...hold, boost: true });
    expect(range.sim.arsenal.rockets.map((r) => r.id)).toEqual([2, 3]);
    expect(range.sim.arsenal.traps).toHaveLength(2);
    expect(author.events).toContainEqual({ type: "swatted", from: "car1" });
    expect(range.sim.events).toContainEqual(expect.objectContaining({ type: "swat", by: "car0", of: "car1" }));
  });
});

it("предмет, нитро, щит, взятые группы и перехватчик в полёте переживают снимок", () => {
  const range = new Range([10, 30]);
  const [a, b] = range.cars;
  a.fighter.item = "shield";
  b.fighter.nitro = 1.25;
  b.fighter.shield = 0.5;
  b.race.taken = [0, 2, 1];
  b.fighter.emp = 0.75;
  b.fighter.grounded = 3;
  range.sim.arsenal.charges.push({ owner: a, left: 11 });
  range.sim.arsenal.rockets.push({ ...flying(a, b), x: 12, y: 0, heading: 1.5, left: 60 });
  const io = new StateWriter();
  range.sim.sync(io);
  const copy = new Range([10, 30]);
  copy.sim.sync(new StateReader(io.done()));
  expect(copy.sim.arsenal.rockets).toEqual([expect.objectContaining({ def: ITEMS.interceptor, owner: copy.cars[0], homing: copy.cars[1], left: 60, seeker: true, life: 5 })]);
  expect(copy.cars.map((r) => [r.fighter.item, r.fighter.nitro, r.fighter.shield, r.race.taken, r.fighter.emp, r.fighter.grounded])).toEqual([
    ["shield", 0, 0, [0, 0, 0], 0, 0],
    [null, 1.25, 0.5, [0, 2, 1], 0.75, 3],
  ]);
  expect(copy.sim.arsenal.charges).toEqual([{ owner: copy.cars[0], left: 11 }]);
});
