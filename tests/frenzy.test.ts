import { beforeAll, describe, expect, it } from "vitest";
import { SHERSHEN } from "../src/game/content/cars";
import { ITEMS } from "../src/game/content/items";
import { ROCKET, TRAPS } from "../src/game/content/weapons";
import { launchAt } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { loadPhysics } from "../src/game/sim/sim";
import { trapAt } from "../src/game/sim/traps";
import { createCommands, type SimEvent } from "../src/game/sim/types";
import { StateReader, StateWriter } from "../src/online/wire";
import { flying, hold, Shooting, type Spot } from "./helpers";

beforeAll(loadPhysics);

const gas = createCommands();
const use = { ...gas, boost: true };
const kmh = (range: Shooting, car = 0) => localVelocity(range.cars[car].car).forward * 3.6;
const TOP = SHERSHEN.maxSpeed * 3.6;

/** Машина на прямой с включённым «Шаленством» и заданной скоростью, км/ч. */
function raging(speed: number, others: readonly Spot[] = []): Shooting {
  const range = new Shooting([{ at: 200 }, ...others]);
  const [racer] = range.cars;
  launchAt(racer, speed / 3.6);
  racer.fighter.item = "frenzy";
  range.step(use, ...others.map(() => gas));
  return range;
}
const hurts = (events: readonly SimEvent[]) => events.filter((e) => e.type === "hurt");

describe("«Шаленство»: ход", () => {
  it("с хода сразу +12 км/ч, но не дальше нового предела, стоящую машину с места не бросает дальше", () => {
    expect(kmh(raging(80))).toBeCloseTo(92, 0);
    const near = kmh(raging(TOP * 1.3 - 5));
    expect(near).toBeLessThanOrEqual(TOP * 1.3);
    expect(near).toBeGreaterThan(TOP * 1.3 - 1.5);
    expect(kmh(raging(TOP * 1.35))).toBeLessThan(TOP * 1.35);
  });

  it("предел выше на 30 %, тяга на 60 %, держится 3,5 с", () => {
    const range = raging(TOP * 1.28);
    const { fighter } = range.cars[0];
    expect(fighter.push()).toEqual({ thrust: 1.6, top: 1.3 });
    let best = 0;
    range.until(() => {
      best = Math.max(best, kmh(range));
      return fighter.frenzy === 0;
    }, 4, gas);
    expect(best / TOP).toBeGreaterThan(1.285);
    expect(best / TOP).toBeLessThanOrEqual(1.3 + 1e-4);
    expect(range.sim.time).toBeGreaterThan(3.5);
  });

  it("с нитро не складывается: действует большее", () => {
    const range = raging(60);
    const { fighter } = range.cars[0];
    fighter.nitro = 2;
    expect(fighter.push()).toEqual({ thrust: 1.6, top: 1.3 });
    fighter.frenzy = 0;
    expect(fighter.push()).toEqual({ thrust: 1.4, top: 1.18 });
  });

  it("в конце предел возвращается за полсекунды, а скорость не обрезается", () => {
    const range = raging(TOP * 1.25);
    const { fighter } = range.cars[0];
    const log = range.until(() => fighter.frenzy === 0, 4, gas);
    expect(log[0]).toContainEqual({ type: "calmed" });
    const before = kmh(range);
    expect(fighter.rage).toBeCloseTo(1, 6);
    range.step(gas);
    expect(before - kmh(range)).toBeLessThan(1);
    range.until(() => false, 0.25, gas);
    expect(fighter.rage).toBeGreaterThan(0.4);
    expect(fighter.rage).toBeLessThan(0.6);
    range.until(() => false, 0.3, gas);
    expect([fighter.rage, fighter.push()]).toEqual([0, { thrust: 1, top: 1 }]);
  });

  it("руль и тормоз остаются у водителя", () => {
    const range = raging(100);
    range.until(() => false, 0.5, { ...gas, steer: 1 });
    expect(range.cars[0].car.yawRate).toBeGreaterThan(0.2);
    const before = kmh(range);
    range.until(() => false, 0.5, hold);
    expect(kmh(range)).toBeLessThan(before - 20);
  });
});

describe("«Шаленство»: защита", () => {
  it("ракета исчезает без урона и потери хода", () => {
    const range = raging(80, [{ at: 160 }]);
    const [racer, shooter] = range.cars;
    range.sim.arsenal.rockets.push({ ...flying(shooter, racer), def: ROCKET, seeker: false, homing: null });
    const log = range.until(() => range.sim.arsenal.rockets.length === 0, 2, gas);
    expect(hurts(log[0])).toEqual([expect.objectContaining({ cause: "rocket", result: "immune", damage: 0 })]);
    expect(racer.fighter.armour).toBe(racer.fighter.maxArmour);
  });

  it("чужая мина взрывается без урона, масло не действует и остаётся на дороге", () => {
    const range = raging(80, [{ at: 700 }]);
    const [racer] = range.cars;
    for (const [i, def] of [TRAPS.mine, TRAPS.oil].entries()) {
      range.sim.arsenal.traps.push(trapAt(range.sim.track, { id: 30 + i, def, owner: "car1", x: racer.car.x + 15 + 12 * i, y: racer.car.y, age: 5 }));
    }
    let slowest = Infinity;
    const log = range.until(() => {
      slowest = Math.min(slowest, kmh(range));
      return false;
    }, 1.8, gas);
    expect(hurts(log[0])).toEqual([expect.objectContaining({ cause: "mine", result: "immune", damage: 0 })]);
    expect(range.sim.arsenal.traps.map((t) => t.def.kind)).toEqual(["oil"]);
    expect(slowest).toBeGreaterThan(88);
    expect(racer.fighter).toMatchObject({ slide: 0, armour: racer.fighter.maxArmour });
  });

  it("волна и ЭМИ не берут, прежние масло и ЭМИ снимаются", () => {
    const range = new Shooting([{ at: 200 }, { at: 204, offset: 3 }]);
    const [racer, rival] = range.cars;
    racer.fighter.jam = 1;
    racer.slip(TRAPS.oil, 0, 0.5);
    expect(racer.fighter.slide).toBeGreaterThan(0);
    racer.fighter.item = "frenzy";
    range.step({ ...hold, boost: true });
    expect(racer.fighter).toMatchObject({ jam: 0, slide: 0 });
    for (const item of ["impulse", "emp"] as const) {
      rival.fighter.item = item;
      const { lateral } = localVelocity(racer.car);
      range.step(hold, { ...hold, boost: true });
      if (item === "emp") for (let i = 1; i < Math.round(ITEMS.emp.warn * 60); i++) range.step(hold, hold);
      expect(hurts(racer.events)).toEqual([expect.objectContaining({ cause: item, result: "immune" })]);
      expect(localVelocity(racer.car).lateral).toBeCloseTo(lateral, 1);
    }
    expect(racer.fighter.jam).toBe(0);
  });

  it("щит при этом не тратится", () => {
    const range = raging(60);
    const { fighter } = range.cars[0];
    fighter.shield = 3;
    expect(fighter.guard()).toBe("immune");
    expect(fighter.shield).toBe(3);
  });

  /** Соперник бьёт в бок со скоростью 7 м/с. Возвращает, на сколько метров каждого сдвинуло за 0,4 с. */
  const swiped = (rage: boolean) => {
    const range = new Shooting([{ at: 300, offset: 0 }, { at: 300, offset: 2.6 }]);
    const [racer, rival] = range.cars;
    for (const r of range.cars) launchAt(r, 25);
    if (rage) racer.fighter.frenzy = 3;
    const start = racer.location.offset;
    rival.shove(-7);
    let turned = 0;
    range.until(() => {
      turned = Math.max(turned, Math.abs(racer.car.yawRate));
      return false;
    }, 0.4, gas, gas);
    return { moved: Math.abs(racer.location.offset - start), turned, bumped: range.sim.racers.length };
  };

  it("чужой толчок в бок машину не сдвигает", () => {
    expect(swiped(false).moved).toBeGreaterThan(0.3);
    expect(swiped(true).moved).toBeLessThan(0.1);
    expect(swiped(true).turned).toBeLessThan(0.05);
  });

  it("таран не усилен: переднюю толкает не сильнее, чем та же машина на той же скорости", () => {
    const rammed = (rage: boolean) => {
      const range = new Shooting([{ at: 300 }, { at: 300 + SHERSHEN.length + 1 }]);
      const [racer, victim] = range.cars;
      launchAt(racer, 33);
      launchAt(victim, 22);
      if (rage) racer.fighter.frenzy = 3;
      let best = 0;
      range.until(() => {
        best = Math.max(best, kmh(range, 1));
        return false;
      }, 0.3, hold, hold);
      return best;
    };
    expect(rammed(true)).toBeCloseTo(rammed(false), 0);
  });

  it("стены держат: сквозь борт не проехать", () => {
    const range = raging(120);
    const [racer] = range.cars;
    range.until(() => false, 3, { ...gas, steer: 1 });
    const { halfWidth } = range.sim.track.main.at(racer.location.s);
    expect(Math.abs(racer.location.offset)).toBeLessThan(halfWidth + 0.1);
    expect(racer.race.touches).toBeGreaterThan(0);
  });

  it("«Шаленство» и остаток после него переживают снимок", () => {
    const range = raging(100);
    const { fighter } = range.cars[0];
    range.until(() => fighter.frenzy === 0, 4, gas);
    range.until(() => false, 0.2, gas);
    const io = new StateWriter();
    range.sim.sync(io);
    const copy = new Shooting([{ at: 200 }]);
    copy.sim.sync(new StateReader(io.done()));
    expect(copy.cars[0].fighter.rage).toBeCloseTo(fighter.rage, 5);
    expect(copy.cars[0].fighter.frenzy).toBe(0);
    expect(ITEMS.frenzy.fade).toBe(0.5);
  });
});
