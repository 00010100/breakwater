import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { CARS, SHERSHEN } from "../src/game/content/cars";
import { type ItemId, ITEMS } from "../src/game/content/items";
import { COMBAT, ROCKET, TRAPS } from "../src/game/content/weapons";
import { launchAt } from "../src/game/meter";
import { CAMERA_MODES, CameraRig } from "../src/game/render/camera";
import { cameraSubject } from "../src/game/render/subject";
import { localVelocity } from "../src/game/sim/car";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { threatsTo } from "../src/game/sim/threats";
import { MAIN } from "../src/game/sim/track";
import { type Commands, createCommands, type SimEvent } from "../src/game/sim/types";
import { StateReader, StateWriter } from "../src/online/wire";
import { track, TRACK_KITS } from "./helpers";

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
      { items: true },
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

/** Автопилот едет круг за кругом по выбранной ветке. use — когда жать третий слот. */
function laps(route: string, count: number, use: (sim: Simulation) => boolean = () => false, items = true) {
  const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: -14, offset: 0 } }], { items });
  const [racer] = sim.racers;
  // Мимо предмета автопилот не проедет: он держится середины ветки.
  const driver = new Driver(track, SHERSHEN, { route, line: () => 0 });
  const cmd = createCommands();
  const picked: { lap: number; item: ItemId }[] = [];
  while (racer.race.laps.length < count && sim.time < count * 50) {
    driver.drive(racer.car, racer.location, cmd);
    cmd.boost = use(sim);
    sim.step([cmd]);
    for (const e of racer.events) if (e.type === "pickup") picked.push({ lap: racer.race.lap, item: e.item });
  }
  return { sim, racer, picked };
}

describe("предметы на трассе", () => {
  it("на короткой ветке «Терміналу 07» щит, на длинной нитро, один раз за круг", () => {
    const always = () => true;
    const fork = (route: string) => laps(route, 2, always).picked.filter((p) => p.item === "shield" || p.item === "nitro");
    expect(fork(MAIN)).toEqual([{ lap: 1, item: "shield" }, { lap: 2, item: "shield" }]);
    expect(fork("long")).toEqual([{ lap: 1, item: "nitro" }, { lap: 2, item: "nitro" }]);
  });

  it("с занятым слотом предмет остаётся на дороге: ни замены, ни пропажи", () => {
    const { racer, picked } = laps("long", 2);
    expect(picked).toEqual([{ lap: 1, item: "nitro" }]);
    expect(racer.fighter.item).toBe("nitro");
    // Второй круг группу не израсходовал: слот был занят.
    expect(racer.race.pickups).toEqual([]);
  });

  it("у каждой машины свой экземпляр: лидер не забирает предмет у остальных", () => {
    const [{ spots }] = track.pickups;
    const spot = spots.find((s) => s.path === MAIN)!;
    const sim = new Simulation(track, [0, 1, 2].map((i) => ({ id: `c${i}`, def: SHERSHEN, grid: { at: spot.at - 8 - 7 * i, offset: 0 } })), { items: true });
    // Машины стоят на втором круге прямо перед предметом.
    for (const r of sim.racers) r.race.lap = 2;
    const taken = new Set<string>();
    for (let i = 0; i < 60 * 4; i++) {
      sim.step(sim.racers.map(() => gas));
      for (const r of sim.racers) if (r.events.some((e) => e.type === "pickup")) taken.add(r.id);
    }
    expect([...taken]).toEqual(["c0", "c1", "c2"]);
  });

  it("на том же круге второй раз не даётся, даже если вернуться", () => {
    const [{ spots }] = track.pickups;
    const spot = spots.find((s) => s.path === MAIN)!;
    const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: spot.at, offset: 0 } }], { items: true });
    const [racer] = sim.racers;
    racer.race.lap = 1;
    let picked = 0;
    for (let i = 0; i < 60 * 6; i++) {
      sim.step([{ ...hold, boost: true }]);
      picked += racer.events.filter((e) => e.type === "pickup").length;
    }
    expect(picked).toBe(1);
    expect(racer.race.pickups).toEqual(["fork"]);
  });

  it("в испытании на время предметов нет", () => {
    expect(laps("long", 1, () => true, false).picked).toEqual([]);
  });

  it("места лежат на дороге, у каждого есть место машине", () => {
    for (const { track: t, name } of TRACK_KITS) {
      for (const { spots } of t.pickups) {
        for (const s of spots) {
          const path = t.branches.find((b) => b.id === s.path)?.path ?? t.main;
          expect(Math.abs(s.offset) + 1, `${name}, ${s.path} ${s.at}`).toBeLessThan(path.at(s.at).paved);
          expect(s.items.length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe("что лежит на ветках, видно заранее", () => {
  /** Самая быстрая машина. */
  const top = Math.max(...CARS.map((c) => c.maxSpeed));
  /** За столько метров до острова ветку уже не сменить. */
  const LATE = 15;

  it.each(TRACK_KITS.map((k) => [k.name, k] as const))("%s: оба знака в кадре за 1,5 с до выбора в любом виде", (_, { track: t }) => {
    const [branch] = t.branches;
    const [fork] = t.pickups;
    // Нос острова: край ветки отошёл от края главной дороги.
    let nose = 0;
    for (let s = 0; nose === 0; s += 0.5) {
      const p = branch.path.offsetPoint(s, -branch.side * branch.path.at(s).halfWidth);
      const on = t.main.project(p.x, p.y);
      if (branch.side * on.offset - t.main.at(on.s).halfWidth >= 2.6) nose = on.s;
    }
    const signs = fork.spots.map((s) => t.main.offsetPoint(s.sign!.at, s.sign!.offset));
    // Знак своей стороны: предмет ветки лежит там, куда она уходит.
    for (const s of fork.spots) expect(Math.sign(s.sign!.offset)).toBe(s.path === MAIN ? -branch.side : branch.side);
    for (const [w, h] of [[667, 375], [844, 390]]) {
      const sim = new Simulation(t, [{ id: "a", def: SHERSHEN, grid: { at: -14, offset: 0 } }]);
      const [racer] = sim.racers;
      const driver = new Driver(t, SHERSHEN);
      const cmd = createCommands();
      const rigs = CAMERA_MODES.map((mode) => {
        const rig = new CameraRig(mode);
        rig.setAspect(w / h);
        rig.snap(cameraSubject(t, racer));
        return { mode, rig, from: Infinity };
      });
      const p = new THREE.Vector3();
      while (rigs.some((r) => r.from === Infinity) && (racer.race.lap === 0 || racer.location.progress < nose)) {
        driver.drive(racer.car, racer.location, cmd);
        sim.step([cmd]);
        for (const r of rigs) {
          r.rig.update(cameraSubject(t, racer), SIM_DT);
          const seen = signs.every((q) => {
            p.set(q.x, 0, -q.y).project(r.rig.camera);
            return Math.abs(p.x) < 0.95 && Math.abs(p.y) < 0.95 && p.z < 1;
          });
          if (seen && racer.race.lap === 1) r.from = Math.min(r.from, racer.location.progress);
        }
      }
      for (const { mode, from } of rigs) expect((nose - LATE - from) / top, `${mode}, ${w}×${h}, нос ${nose}, видно с ${from.toFixed(0)}`).toBeGreaterThan(1.5);
      sim.dispose();
    }
  });
});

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
    const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: 10, offset: 0 } }], { items: true });
    const [racer] = sim.racers;
    racer.fighter.item = "shield";
    sim.step([boost]);
    expect(racer.events).toContainEqual({ type: "denied", slot: "item", reason: "locked" });
    expect(racer.fighter.item).toBe("shield");
  });
});

describe("нитро", () => {
  it("+18 % к пределу и +40 % к тяге на две секунды, потом всё как было", () => {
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
    // Прямая коротка, чтобы упереться в предел, поэтому он проверяется по тяге: на нём она равна воздуху.
    expect(Math.sqrt(ITEMS.nitro.thrust)).toBeCloseTo(1.18, 2);
    expect(top(true)).toBeGreaterThan(SHERSHEN.maxSpeed * 1.1);
    expect(top(false)).toBeLessThanOrEqual(SHERSHEN.maxSpeed * 1.001);

    const range = new Range([10]);
    range.give(0, "nitro");
    range.step(boost);
    range.run(ITEMS.nitro.seconds - 0.1, () => gas);
    expect(range.cars[0].fighter.thrust).toBe(1.4);
    range.run(0.1, () => gas);
    expect(range.cars[0].fighter.thrust).toBe(1);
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
    expect(target.takeHit(ROCKET.damage)).toBe("hit");
    expect(target.fighter.armour).toBe(50);
  });

  it("гасит и масло: ни потери хода, ни скольжения", () => {
    const range = shielded();
    const [, target] = range.cars;
    launchAt(target, 25);
    expect(target.slip(TRAPS.oil)).toEqual({ result: "blocked", slowed: 0 });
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
    expect(target.takeHit(500)).toBe("breach");
    target.fighter.shield = 3;
    expect(target.takeHit(50)).toBe("immune");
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
      expect(hurt).toEqual([{ type: "hurt", by: "car0", cause: "interceptor", result: "hit", damage: 40, slowed: 0 }]);
      expect(range.cars[1].fighter.armour).toBe(60);
    }
  });

  it("цель предупреждена с самого пуска, остальным он не грозит", () => {
    const { threats, range } = chase(20);
    expect(threats.filter((t) => t.flying)).toHaveLength(1);
    expect(threatsTo(range.sim, range.cars[0])).toEqual([]);
  });

  it("без цели в конусе не пускается и остаётся в слоте", () => {
    const { range, fired } = chase(-20);
    expect(fired).toBe(false);
    expect(range.cars[0].fighter.item).toBe("interceptor");
    range.step(boost, gas);
    expect(range.cars[0].events).toContainEqual({ type: "denied", slot: "item", reason: "target" });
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
    range.sim.arsenal.rockets.push({ id: 77, def: ITEMS.interceptor, owner: shooter, x: shooter.car.x, y: shooter.car.y, px: 0, py: 0, heading: Math.PI / 2, homing: target, left: 75 });
    const [, hurt] = range.run(1.6, () => hold);
    expect(hurt.filter((e) => e.type === "hurt")).toEqual([]);
  });

  it("за секунду доворачивает не больше 60 градусов", () => {
    const range = new Range([{ at: 10, offset: -5 }, { at: 24, offset: 5 }]);
    range.give(0, "interceptor");
    range.sim.arsenal.aim();
    range.cars[0].mark = range.cars[1];
    range.step(boost, hold);
    const [rocket] = range.sim.arsenal.rockets;
    const before = rocket.heading;
    range.step(hold, hold);
    expect(Math.abs(rocket.heading - before)).toBeCloseTo((60 * Math.PI) / 180 / 60, 5);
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
  const pulse = (shield = false) => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 48, offset: 0 }, { at: 55, offset: 0 }]);
    if (shield) range.cars[1].fighter.shield = 3;
    range.give(0, "emp");
    range.give(1, "nitro");
    range.step(boost, hold, hold);
    return range;
  };

  it("на 1,5 с отключает оба модуля в 9 м, дальних и своё оружие не трогает", () => {
    const range = pulse();
    expect(range.cars.map((r) => r.fighter.denial("front"))).toEqual([null, "jammed", null]);
    expect(range.cars[1].fighter.denial("rear")).toBe("jammed");
    const { energy } = range.cars[1].fighter;
    range.step(hold, { ...hold, fire: true });
    expect(range.cars[1].events).toContainEqual({ type: "denied", slot: "front", reason: "jammed" });
    expect(range.cars[1].fighter.energy).toBe(energy);
    range.run(ITEMS.emp.seconds, () => hold);
    expect(range.cars[1].fighter.denial("front")).toBeNull();
  });

  it("третий слот у цели работает", () => {
    const range = pulse();
    range.step(hold, { ...hold, boost: true });
    expect(range.cars[1].fighter.nitro).toBeGreaterThan(0);
  });

  it("щит его гасит", () => {
    const { cars } = pulse(true);
    expect(cars[1].fighter).toMatchObject({ jam: 0, shield: 0 });
    expect(cars[0].events).toContainEqual({ type: "scored", target: "car1", cause: "emp", result: "blocked", damage: 0, slowed: 0 });
  });
});

describe("импульс", () => {
  /** Четыре машины: стрелок, сосед справа, преследователь и далёкий. */
  const wave = (shield = false) => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 40, offset: 4 }, { at: 34.5, offset: 0 }, { at: 60, offset: 0 }]);
    for (const r of range.cars) launchAt(r, 20);
    if (shield) range.cars[1].fighter.shield = 3;
    const armour = range.cars.map((r) => r.fighter.armour);
    const start = range.cars.map((r) => ({ ...r.car }));
    range.give(0, "impulse");
    range.step(boost, gas, gas, gas);
    const events = range.cars.map((r) => [...r.events]);
    return { range, start, armour, events };
  };

  it("толкает всех в 7 м, дальних не трогает, урона и разворота нет", () => {
    const { range, start, armour, events } = wave();
    const side = range.cars.map((r) => localVelocity(r.car).lateral);
    expect(side[1]).toBeGreaterThan(4);
    // Преследователя толчок тормозит, а не подгоняет.
    expect(range.speed(2)).toBeLessThan(17);
    expect(range.speed(3)).toBeCloseTo(20, 0);
    expect(range.cars.map((r) => r.fighter.armour)).toEqual(armour);
    for (const r of range.cars) expect(Math.abs(r.car.yawRate)).toBeLessThan(0.01);
    expect(events[0].filter((e) => e.type === "scored").map((e) => e.type === "scored" && e.target)).toEqual(["car1", "car2"]);
    range.run(0.6, () => gas);
    // Сдвиг заметный: больше метра вбок.
    expect(Math.abs(range.cars[1].car.y - start[1].y)).toBeGreaterThan(1.2);
    for (const r of range.cars) expect(Math.abs(r.car.heading - start[0].heading)).toBeLessThan(0.05);
  });

  it("машину впереди сдвигает вбок и не ускоряет", () => {
    const range = new Range([{ at: 40, offset: 0 }, { at: 45.5, offset: 0 }]);
    for (const r of range.cars) launchAt(r, 20);
    range.give(0, "impulse");
    range.step(boost, gas);
    expect(localVelocity(range.cars[1].car).forward).toBeLessThan(20.3);
    expect(Math.abs(localVelocity(range.cars[1].car).lateral)).toBeGreaterThan(3);
  });

  it("щит его гасит", () => {
    const { range, events } = wave(true);
    expect(events[1]).toContainEqual(expect.objectContaining({ type: "hurt", cause: "impulse", result: "blocked" }));
    expect(Math.abs(localVelocity(range.cars[1].car).lateral)).toBeLessThan(0.1);
    expect(range.cars[1].fighter.shield).toBe(0);
  });
});

it("предмет, нитро, щит, взятые группы и перехватчик в полёте переживают снимок", () => {
  const range = new Range([10, 30]);
  const [a, b] = range.cars;
  a.fighter.item = "shield";
  b.fighter.nitro = 1.25;
  b.fighter.shield = 0.5;
  b.race.pickups.push("fork");
  range.sim.arsenal.rockets.push({ id: 5, def: ITEMS.interceptor, owner: a, x: 12, y: 0, px: 12, py: 0, heading: 1.5, homing: b, left: 60 });
  const io = new StateWriter();
  range.sim.sync(io);
  const copy = new Range([10, 30]);
  copy.sim.sync(new StateReader(io.done()));
  expect(copy.sim.arsenal.rockets).toEqual([expect.objectContaining({ def: ITEMS.interceptor, owner: copy.cars[0], homing: copy.cars[1], left: 60 })]);
  expect(copy.cars.map((r) => [r.fighter.item, r.fighter.nitro, r.fighter.shield, r.race.pickups])).toEqual([
    ["shield", 0, 0, []],
    [null, 1.25, 0.5, ["fork"]],
  ]);
});
