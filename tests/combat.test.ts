import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { SHERSHEN } from "../src/game/content/cars";
import { COMBAT, ROCKET, type TrapId, TRAPS } from "../src/game/content/weapons";
import { launchAt } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { locate } from "../src/game/sim/track";
import { layTrap } from "../src/game/sim/traps";
import type { Commands, SimEvent } from "../src/game/sim/types";
import { createCommands } from "../src/game/sim/types";
import { track } from "./helpers";

beforeAll(loadPhysics);

const { mine, oil } = TRAPS;
const gas = createCommands();
const hold: Commands = { ...gas, brake: true };
const seconds = (s: number) => Math.round(s / SIM_DT);

interface Spot {
  at: number;
  offset?: number;
  trap?: TrapId;
}

/** Машины на прямой вдоль причала. Стоят, пока оружие не разрешат. */
class Range {
  readonly sim: Simulation;

  constructor(spots: readonly Spot[], ready = true) {
    this.sim = new Simulation(
      track,
      spots.map((s, i) => ({
        id: `car${i}`,
        def: SHERSHEN,
        grid: { at: s.at, offset: s.offset ?? 0 },
        loadout: { front: ROCKET, rear: TRAPS[s.trap ?? "oil"] },
      })),
    );
    if (ready) this.run(COMBAT.lockSeconds + 0.1, () => hold);
  }

  get cars() {
    return this.sim.racers;
  }

  step(...commands: Commands[]): void {
    this.sim.step(this.cars.map((_, i) => commands[i] ?? hold));
  }

  /** Ехать заданное время. Возвращает события каждой машины. */
  run(time: number, commands: (car: number) => Commands): SimEvent[][] {
    const log: SimEvent[][] = this.cars.map(() => []);
    for (let i = 0; i < seconds(time); i++) {
      this.sim.step(this.cars.map((_, k) => commands(k)));
      this.cars.forEach((r, k) => log[k].push(...r.events));
    }
    return log;
  }

  speed(car: number): number {
    return Math.hypot(this.cars[car].car.vx, this.cars[car].car.vy);
  }
}

const fire: Commands = { ...hold, fire: true };
const trap: Commands = { ...hold, trap: true };
const hurts = (events: readonly SimEvent[]) => events.filter((e) => e.type === "hurt");

describe("заряды", () => {
  it("на старте два, каждое применение стоит один, без зарядов оружие не срабатывает", () => {
    const { sim, cars } = new Range([{ at: 10 }]);
    const [{ fighter }] = cars;
    expect(fighter.energy).toBe(COMBAT.energy.start);
    sim.step([fire]);
    expect(fighter.energy).toBe(1);
    sim.step([trap]);
    expect(fighter.energy).toBe(0);
    for (let i = 0; i < seconds(2.6); i++) sim.step([hold]);
    sim.step([fire]);
    expect(cars[0].events).toContainEqual({ type: "denied", slot: "front", reason: "energy" });
    expect(sim.events).toEqual([]);
  });

  it("сами восстанавливаются раз в 9 секунд, но не больше трёх и не впрок", () => {
    const range = new Range([{ at: 10 }], false);
    const [{ fighter }] = range.cars;
    range.run(8.9, () => hold);
    expect(fighter.energy).toBe(2);
    const [events] = range.run(0.2, () => hold);
    expect(fighter.energy).toBe(COMBAT.energy.max);
    expect(events).toContainEqual({ type: "charge" });
    range.run(20, () => hold);
    expect(fighter.energy).toBe(COMBAT.energy.max);
    range.step(fire);
    range.run(8.8, () => hold);
    expect(fighter.energy).toBe(2);
  });

  it("полоса даёт заряд один раз за круг", () => {
    const { sim, cars } = new Range([{ at: -14 }], false);
    const [racer] = cars;
    const line = (path: string) => (path === "main" ? 4.2 : 0);
    const driver = new Driver(track, SHERSHEN, { route: "long", line });
    const cmd = createCommands();
    let strips = 0;
    let charges = 0;
    while (racer.race.laps.length < 2 && sim.time < 120) {
      driver.drive(racer.car, racer.location, cmd);
      // Тратим сразу, чтобы батарея не переполнялась.
      cmd.fire = racer.fighter.energy > 0;
      const before = racer.fighter.energy;
      sim.step([cmd]);
      const spent = sim.events.some((e) => e.type === "launch") ? 1 : 0;
      const got = racer.events.filter((e) => e.type === "strip").length;
      const timed = racer.events.filter((e) => e.type === "charge").length;
      expect(racer.fighter.energy).toBe(before - spent + got + timed);
      strips += got;
      charges += timed;
    }
    expect(strips).toBe(2 * track.strips.length);
    expect(charges).toBeGreaterThanOrEqual(6);
  });

  it("первые три секунды оружие закрыто у всех", () => {
    const range = new Range([{ at: 20 }, { at: 40 }], false);
    const both = { ...hold, fire: true, trap: true };
    const log = range.run(COMBAT.lockSeconds - 0.05, () => both);
    for (const events of log) {
      expect(events.every((e) => e.type === "denied" && e.reason === "locked")).toBe(true);
    }
    expect(range.cars.map((r) => r.fighter.energy)).toEqual([2, 2]);
    range.run(0.1, () => both);
    expect(range.cars.map((r) => r.fighter.energy)).toEqual([0, 0]);
  });

  it("у каждого модуля свой таймер, запас общий", () => {
    const { sim, cars } = new Range([{ at: 10 }]);
    const [{ fighter }] = cars;
    fighter.energy = 3;
    sim.step([fire]);
    expect(fighter.denial("front")).toBe("cooldown");
    expect(fighter.denial("rear")).toBeNull();
    sim.step([trap]);
    expect(fighter.energy).toBe(1);
    for (let i = 0; i < seconds(ROCKET.cooldown); i++) sim.step([hold]);
    expect(fighter.denial("front")).toBeNull();
    expect(fighter.denial("rear")).toBe("cooldown");
  });
});

describe("ракета", () => {
  it("попадает в машину впереди: минус 50 брони и до 10% скорости", () => {
    const range = new Range([{ at: 10 }, { at: 30 }]);
    range.run(1, () => gas);
    const before = range.speed(1);
    expect(range.cars[0].aim?.target).toBe(range.cars[1]);
    range.step({ ...gas, fire: true }, gas);
    let hit = false;
    while (!hit) {
      const was = range.speed(1);
      range.step(gas, gas);
      hit = hurts(range.cars[1].events).length > 0;
      if (hit) {
        expect(range.speed(1) / was).toBeGreaterThan(0.89);
        expect(range.speed(1) / was).toBeLessThan(0.93);
      }
      expect(range.sim.time).toBeLessThan(6);
    }
    expect(before).toBeGreaterThan(5);
    expect(range.cars[1].fighter.armour).toBe(50);
    expect(range.cars[0].events).toContainEqual({
      type: "scored",
      target: "car1",
      cause: "rocket",
      result: "hit",
      damage: 50,
      slowed: 0,
    });
  });

  it("летит 50 м/с, исчезает через 55 м и не цепляет стрелка", () => {
    const range = new Range([{ at: 10 }]);
    range.step(fire);
    const start = range.cars[0].car.x;
    let far = 0;
    let time = 0;
    while (range.sim.arsenal.rockets.length > 0) {
      far = range.sim.arsenal.rockets[0].x - start;
      range.step(hold);
      time += SIM_DT;
    }
    const nose = SHERSHEN.length / 2;
    expect(far).toBeGreaterThan(ROCKET.range + nose - 1);
    expect(far).toBeLessThanOrEqual(ROCKET.range + nose);
    expect(time).toBeCloseTo((ROCKET.range + nose) / ROCKET.speed, 1);
    expect(range.cars[0].fighter.armour).toBe(100);
  });

  it("не пролетает сквозь машину ни с какого расстояния, даже навстречу", () => {
    for (let gap = 4.6; gap < 40; gap += 0.37) {
      const range = new Range([{ at: 10 }, { at: 10 + gap }]);
      range.step(fire);
      const log = range.run(1.2, () => hold);
      expect(hurts(log[1])).toHaveLength(1);
    }
  });

  it("стена останавливает ракету, и через стену цель не видна", () => {
    // Прямая вдоль причала и выход из шпильки разделены бортами.
    const range = new Range([{ at: 70 }, { at: 90 }]);
    const [shooter] = range.cars;
    const wall = { x: shooter.car.x, y: shooter.car.y + 30 };
    expect(locate(track, wall.x, wall.y).offset).not.toBe(0);
    shooter.car.heading = 0;
    range.sim.arsenal.aim();
    expect(shooter.aim).toBeNull();
    range.sim.arsenal.rockets.push({
      id: 99,
      def: ROCKET,
      owner: shooter,
      x: shooter.car.x,
      y: shooter.car.y,
      px: 0,
      py: 0,
      heading: 0,
      homing: null,
      left: ROCKET.range,
    });
    let blast: { y: number; hit: boolean } | null = null;
    for (let i = 0; i < 60 && !blast; i++) {
      range.step(hold);
      const e = range.sim.events.find((q) => q.type === "blast");
      if (e?.type === "blast") blast = e;
    }
    expect(blast?.hit).toBe(false);
    // Борт прямой в 8 м от центра дороги.
    expect(blast?.y).toBeCloseTo(8, 0);
  });

  it("на полном ходу догоняет такую же машину с отрывом до 16 м между бамперами", () => {
    const shot = (gap: number) => {
      const range = new Range([{ at: 10 }, { at: 10 + SHERSHEN.length + gap }]);
      for (const r of range.cars) launchAt(r, SHERSHEN.maxSpeed);
      range.sim.arsenal.aim();
      const seen = range.cars[0].aim !== null;
      range.step({ ...gas, fire: true }, gas);
      return { seen, hit: hurts(range.run(1.5, () => gas)[1]).length > 0 };
    };
    expect(shot(16)).toEqual({ seen: true, hit: true });
    // Прицел обещает не больше, чем ракета умеет.
    for (const gap of [18, 20, 22]) expect(shot(gap).seen).toBe(false);
    expect(shot(24).hit).toBe(false);
  });

  it("помогает прицелиться только в конусе 7 градусов", () => {
    const aimAt = (offset: number) => new Range([{ at: 10 }, { at: 40, offset }]).cars[0].aim;
    expect(aimAt(3)?.target.id).toBe("car1");
    expect(aimAt(-3)?.target.id).toBe("car1");
    expect(aimAt(4.5)).toBeNull();
    expect(aimAt(-4.5)).toBeNull();
  });

  it("не доворачивает в полёте: кто сменил линию после пуска, тот ушёл", () => {
    const shot = (dodge: boolean) => {
      const range = new Range([{ at: 5 }, { at: 32 }]);
      range.run(1.6, () => gas);
      range.step({ ...gas, fire: true }, gas);
      expect(range.sim.arsenal.rockets).toHaveLength(1);
      const log = range.run(1, (car) => (car === 1 && dodge ? { ...gas, steer: 1 } : gas));
      return hurts(log[1]).length;
    };
    expect(shot(false)).toBe(1);
    expect(shot(true)).toBe(0);
  });
});

describe("броня", () => {
  const rolling = () => {
    const range = new Range([{ at: -20 }]);
    range.run(2.5, () => gas);
    return range;
  };

  it("пробой: скорость один раз падает на 45%, 1,2 с тяга слабая, руль и тормоз работают, потом полная броня", () => {
    const range = rolling();
    const [racer] = range.cars;
    const before = range.speed(0);
    expect(racer.takeHit(60)).toBe("hit");
    expect(racer.takeHit(60)).toBe("breach");
    const low = range.speed(0);
    expect(low / before).toBeGreaterThan(0.54);
    expect(low / before).toBeLessThan(0.56);
    const heading = racer.car.heading;
    range.run(0.4, () => ({ ...gas, steer: 1 }));
    expect(racer.car.heading - heading).toBeGreaterThan(0.2);
    range.run(0.75, () => ({ ...gas, steer: -0.4 }));
    expect(range.speed(0)).toBeLessThan(low * 1.05);
    expect(racer.fighter.armour).toBe(0);
    const [events] = range.run(0.1, () => gas);
    expect(events).toContainEqual({ type: "repaired" });
    expect(racer.fighter.armour).toBe(100);
  });

  it("тормоз после пробоя держит как обычно", () => {
    const stop = (blow: number) => {
      const range = rolling();
      const [racer] = range.cars;
      if (blow > 0) racer.takeHit(blow);
      launchAt(racer, 15);
      range.run(0.5, () => hold);
      return range.speed(0);
    };
    expect(stop(100)).toBeCloseTo(stop(0), 6);
  });

  it("108 → 58 → 8 → 0: пробой на третьей ракете, и на экран идёт остаток", () => {
    const range = new Range([{ at: 10 }, { at: 30 }]);
    const [shooter, target] = range.cars;
    target.fighter.armour = 108;
    const left: number[] = [];
    for (let i = 0; i < 3; i++) {
      shooter.fighter.energy = 1;
      range.step(fire);
      const [own] = range.run(ROCKET.cooldown + 0.05, () => hold);
      const scored = own.find((e) => e.type === "scored");
      if (scored?.type === "scored") left.push(scored.damage);
      if (i < 2) expect(target.fighter.armour).toBe([58, 8][i]);
    }
    expect(left).toEqual([50, 50, 8]);
    expect(target.fighter.armour).toBe(target.fighter.maxArmour);
  });

  it("после пробоя две секунды ничего не действует: ни урон, ни масло", () => {
    const range = rolling();
    const [racer] = range.cars;
    racer.takeHit(100);
    range.run(COMBAT.breach.immunity - 0.05, () => gas);
    expect(racer.takeHit(45)).toBe("immune");
    expect(racer.slip(oil)).toBeNull();
    range.run(0.1, () => gas);
    expect(racer.takeHit(45)).toBe("hit");
  });

  it("несколько попаданий сразу тормозят как одно", () => {
    const range = rolling();
    const [racer] = range.cars;
    const before = range.speed(0);
    racer.takeHit(30);
    racer.takeHit(30);
    racer.takeHit(30);
    expect(range.speed(0) / before).toBeCloseTo(COMBAT.hit.speed, 2);
  });

  /** Машина едет круги автопилотом. until — остановиться, когда выполнится условие. */
  const lapping = (laps?: number) => {
    const sim = new Simulation(track, [{ id: "car0", def: SHERSHEN, grid: { at: -14, offset: 0 } }], { laps });
    const [racer] = sim.racers;
    const driver = new Driver(track, SHERSHEN);
    const cmd = createCommands();
    const ride = (until: () => boolean) => {
      do {
        driver.drive(racer.car, racer.location, cmd);
        sim.step([cmd]);
      } while (!until() && sim.time < 240);
      return racer.events;
    };
    const lap = () => ride(() => racer.events.some((e) => e.type === "lap"));
    /** Доехать до места за seconds секунд до линии: на прямой перед ней 31 м/с. */
    const before = (seconds: number) => ride(() => racer.location.progress > track.main.length - seconds * 30 && racer.location.progress < track.main.length - 5);
    return { sim, racer, lap, before };
  };

  it("линия круга возвращает 20, но не больше полной", () => {
    const { racer, lap } = lapping();
    lap();
    racer.takeHit(50);
    expect(lap()).toContainEqual({ type: "patched", armour: 20 });
    expect(racer.fighter.armour).toBe(70);
    lap();
    expect(lap()).toContainEqual({ type: "patched", armour: 10 });
    expect(racer.fighter.armour).toBe(100);
    expect(lap().some((e) => e.type === "patched")).toBe(false);
  });

  it("урон в последние 5 секунд ремонт отменяет, и он не копится", () => {
    const { racer, lap, before } = lapping();
    lap();
    before(2.5);
    racer.takeHit(40);
    expect(lap().some((e) => e.type === "patched")).toBe(false);
    expect(racer.fighter.armour).toBe(60);
    // Следующая линия возвращает свои 20, а не 40 за два круга.
    lap();
    expect(racer.fighter.armour).toBe(80);
  });

  it("две ракеты с перерывом 2,5 с пробивают 100 брони, даже если между ними линия", () => {
    const { sim, racer, lap, before } = lapping();
    lap();
    before(1.2);
    expect(racer.takeHit(ROCKET.damage)).toBe("hit");
    const shot = sim.time;
    lap();
    expect(sim.time - shot).toBeLessThan(ROCKET.cooldown);
    while (sim.time - shot < ROCKET.cooldown) sim.step([gas]);
    expect(racer.takeHit(ROCKET.damage)).toBe("breach");
  });

  it("финиш последнего круга не лечит", () => {
    const { racer, lap } = lapping(2);
    lap();
    racer.takeHit(50);
    const events = lap();
    expect(events.some((e) => e.type === "finish")).toBe(true);
    expect(racer.fighter.armour).toBe(50);
  });

  it("вне линии броня сама не растёт", () => {
    const range = new Range([{ at: 10 }]);
    const [racer] = range.cars;
    racer.takeHit(30);
    range.run(30, () => hold);
    expect(racer.fighter.armour).toBe(70);
  });

  it("сколько бы ни стреляли, машина остаётся на ходу и слушается руля", () => {
    // Хуже не бывает: каждый такт полный урон и свежее масло, два круга подряд.
    const range = new Range([{ at: -14 }], false);
    const [racer] = range.cars;
    const driver = new Driver(track, SHERSHEN);
    const cmd = createCommands();
    let slowest = Infinity;
    let breaches = 0;
    while (racer.race.laps.length < 2 && range.sim.time < 200) {
      driver.drive(racer.car, racer.location, cmd);
      if (range.sim.time > COMBAT.lockSeconds) {
        if (racer.takeHit(100) === "breach") breaches += 1;
        racer.slip(oil);
        slowest = Math.min(slowest, range.speed(0));
      }
      range.step(cmd);
    }
    expect(breaches).toBeGreaterThan(30);
    expect(racer.race.laps).toHaveLength(2);
    expect(racer.race.laps.reduce((n, l) => n + l.returns, 0)).toBe(0);
    expect(slowest).toBeGreaterThan(4);
  });
});

describe("масло", () => {
  /** Машина на прямой с заданной скоростью, впереди чужие пятна. Едет, пока не пройдёт 60 м после первого. */
  const crossing = ({ kmh = 100, patches = [{}] as { along?: number; across?: number }[], steer = 0, owner = "car1" } = {}) => {
    const range = new Range([{ at: 20 }, { at: 160 }]);
    const { sim, cars } = range;
    const [racer] = cars;
    const { car } = racer;
    const [fx, fy, x, y] = [Math.sin(car.heading), Math.cos(car.heading), car.x, car.y];
    for (const { along = 10, across = 0 } of patches) {
      const drop = { id: 90 + sim.arsenal.traps.length, def: oil, owner, carWidth: SHERSHEN.width, x: x + fx * along + fy * across, y: y + fy * along - fx * across };
      sim.arsenal.traps.push(layTrap(track, [], drop).trap);
    }
    launchAt(racer, kmh / 3.6);
    const run = { hits: [] as { slowed: number }[], before: 0, after: 0, slid: 0, drift: 0, time: Infinity, racer };
    // Передние колёса касаются пятна раньше середины машины.
    const edge = 10 - oil.length / 2 - SHERSHEN.length * 0.31;
    let entered = Infinity;
    while (run.time === Infinity && sim.time < 14) {
      const was = localVelocity(car).forward;
      const d0 = (car.x - x) * fx + (car.y - y) * fy;
      range.step({ ...gas, steer: d0 > edge ? steer : 0 });
      const d1 = (car.x - x) * fx + (car.y - y) * fy;
      const passed = (d: number) => sim.time - SIM_DT * ((d1 - d) / (d1 - d0));
      if (d0 < edge && d1 >= edge) entered = passed(edge);
      if (d0 < edge + 60 && d1 >= edge + 60) run.time = passed(edge + 60) - entered;
      for (const e of racer.events) {
        if (e.type !== "hurt") continue;
        if (run.hits.length === 0) [run.before, run.after] = [was, localVelocity(car).forward];
        run.hits.push(e);
      }
      if (racer.fighter.slide > 0) run.slid += SIM_DT;
      if (run.hits.length > 0) run.drift = Math.max(run.drift, Math.abs(localVelocity(car).lateral));
      if (steer !== 0 && run.slid > 0.6) break;
    }
    return run;
  };

  it("на прямой без руля сразу снимает 18 % хода и на 0,9 с ослабляет тягу", () => {
    const { hits, before, after, slid, drift, racer } = crossing();
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ cause: "oil", result: "hit", slowed: 0.18 });
    expect(after / before).toBeCloseTo(1 - oil.loss, 2);
    expect(slid).toBeCloseTo(0.9, 1);
    expect(drift).toBeLessThan(0.2);
    expect(racer.fighter.armour).toBe(100);
  });

  it("к точке через 60 м стоит 0,35–0,65 с на любой гоночной скорости", () => {
    for (const kmh of [80, 100, 124]) {
      const lost = crossing({ kmh }).time - crossing({ kmh, patches: [] }).time;
      expect(lost, `${kmh} км/ч`).toBeGreaterThan(0.35);
      expect(lost, `${kmh} км/ч`).toBeLessThan(0.65);
    }
  });

  it("в повороте уносит наружу, но не разворачивает", () => {
    const wet = crossing({ steer: 1 });
    const dry = crossing({ steer: 1, patches: [] });
    expect(wet.drift).toBeGreaterThan(dry.drift + 1);
    expect(Math.abs(wet.racer.car.yawRate)).toBeLessThan(2.5);
  });

  it("одним бортом, всеми колёсами и по двум пятнам подряд — срабатывает один раз и одинаково", () => {
    const full = crossing();
    const half = crossing({ patches: [{ across: oil.width / 2 + 0.5 }] });
    const two = crossing({ patches: [{}, { along: 14 }] });
    for (const run of [half, two]) {
      expect(run.hits).toHaveLength(1);
      expect(run.time).toBeCloseTo(full.time, 2);
    }
  });

  it("на полном ходу пятно не проскочить", () => {
    expect(crossing({ kmh: 160 }).hits).toHaveLength(1);
  });

  it("своё масло на хозяина не действует", () => {
    expect(crossing({ owner: "car0" }).hits).toEqual([]);
  });

  it("медленнее 15 км/ч только слабеет тяга", () => {
    const range = new Range([{ at: 60 }, { at: 40 }]);
    const [, racer] = range.cars;
    launchAt(racer, 14 / 3.6);
    expect(racer.slip(oil)).toEqual({ result: "hit", slowed: 0 });
    expect(range.speed(1)).toBeCloseTo(14 / 3.6, 3);
    expect(racer.fighter.thrust).toBe(oil.thrust);
  });

  it("пара «машина — пятно» срабатывает один раз, даже если в пятне остановиться", () => {
    const range = new Range([{ at: 40 }, { at: 80 }]);
    range.step(hold, trap);
    const [patch] = range.sim.arsenal.traps;
    [patch.x, patch.y] = [range.cars[0].car.x, range.cars[0].car.y];
    const [events] = range.run(oil.life - 0.2, () => hold);
    expect(hurts(events)).toHaveLength(1);
  });

  it("другое пятно действует не раньше чем через 1,5 с", () => {
    const range = new Range([{ at: 60 }, { at: 40 }]);
    const [, { fighter }] = range.cars;
    expect(fighter.slip(oil)).toBe("hit");
    range.run(1.4, () => hold);
    expect(fighter.slide).toBe(0);
    expect(fighter.slip(oil)).toBeNull();
    range.run(0.15, () => hold);
    expect(fighter.slip(oil)).toBe("hit");
  });

  it("лежит 5 секунд, стоит один заряд и 4 секунды перезарядки", () => {
    const range = new Range([{ at: 40 }]);
    const [{ fighter }] = range.cars;
    const before = fighter.energy;
    range.step(trap);
    expect(before - fighter.energy).toBe(1);
    expect(fighter.cooldown.rear).toBeCloseTo(4, 1);
    range.run(oil.life - 0.1, () => hold);
    expect(range.sim.arsenal.traps).toHaveLength(1);
    range.run(0.2, () => hold);
    expect(range.sim.arsenal.traps).toEqual([]);
  });
});

describe("мина", () => {
  it("взводится за 0,6 с, бьёт на 45 в радиусе 3 м и исчезает", () => {
    const range = new Range([{ at: 40, trap: "mine" }, { at: 34.5 }]);
    range.step(trap, hold);
    const [bomb] = range.sim.arsenal.traps;
    const { car, fighter } = range.cars[1];
    expect(Math.hypot(bomb.x - car.x, bomb.y - car.y)).toBeLessThan(mine.radius);
    range.run(mine.arm - 0.05, () => hold);
    expect(fighter.armour).toBe(100);
    const log = range.run(0.1, () => hold);
    expect(hurts(log[1])).toEqual([{ type: "hurt", by: "car0", cause: "mine", result: "hit", damage: 45, slowed: 0 }]);
    expect(fighter.armour).toBe(55);
    expect(range.sim.arsenal.traps).toEqual([]);
  });

  it("живёт 10 секунд, хозяина не трогает, больше двух от одной машины не бывает", () => {
    const range = new Range([{ at: 40, trap: "mine" }]);
    const [racer] = range.cars;
    range.step(trap);
    const log = range.run(mine.life - 0.1, () => hold);
    expect(hurts(log[0])).toEqual([]);
    expect(range.sim.arsenal.traps).toHaveLength(1);
    range.run(0.2, () => hold);
    expect(range.sim.arsenal.traps).toEqual([]);
    for (let i = 0; i < 4; i++) {
      racer.fighter.energy = 3;
      racer.fighter.cooldown.rear = 0;
      range.step(trap);
      expect(range.sim.arsenal.traps.length).toBeLessThanOrEqual(mine.limit);
    }
  });

  it("машина после возврата прозрачна и для оружия: мины и ракеты её не видят", () => {
    const range = new Range([{ at: 40, trap: "mine" }, { at: 34.5 }]);
    range.step(trap, { ...hold, reset: true });
    expect(range.cars[1].ghost).toBe(true);
    const log = range.run(1.2, () => hold);
    expect(hurts(log[1])).toEqual([]);
  });
});
