import { beforeAll, describe, expect, it } from "vitest";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { CARS, SHERSHEN } from "../src/game/content/cars";
import { DRIFT } from "../src/game/content/drift";
import { DRIFT_SPOTS, type DriftSpot, spotsFor } from "../src/game/content/driftSpots";
import { botOf, LEVELS, RIVALS } from "../src/game/content/rivals";
import { Match, STARTER } from "../src/game/match";
import { localVelocity } from "../src/game/sim/car";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { StateReader, StateWriter } from "../src/online/wire";
import { type Commands, createCommands } from "../src/game/sim/types";
import { stadium } from "../tools/stadium";
import { TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const road = stadium(45);
/** Поворот стадиона начинается здесь. */
const BEND_AT = 160;

/** Одна машина разгоняется по прямой и входит в поворот. */
class Slide {
  readonly sim: Simulation;
  readonly cmd = createCommands();

  constructor(drift = true, start = 60) {
    this.sim = new Simulation(road, [{ id: "a", def: SHERSHEN, grid: { at: start, offset: 1 } }], { drift });
  }
  get me() {
    return this.sim.racers[0];
  }
  get drift() {
    return this.me.drift;
  }
  get slip(): number {
    const { forward, lateral } = localVelocity(this.me.car);
    return (Math.atan2(Math.abs(lateral), forward) * 180) / Math.PI;
  }
  step(over: Partial<Commands> = {}): void {
    Object.assign(this.cmd, createCommands(), over);
    this.sim.step([this.cmd]);
  }
  to(s: number): this {
    while (this.me.location.s < s) this.step();
    return this;
  }
  /** Нажать тормоз на ticks тактов с повёрнутым рулём и отпустить. */
  tap(ticks: number, steer = -0.8): this {
    for (let i = 0; i < 4; i++) this.step({ steer });
    for (let i = 0; i < ticks; i++) this.step({ steer, brake: true });
    this.step({ steer });
    return this;
  }
  hold(seconds: number, steer = -0.8, over: Partial<Commands> = {}): this {
    for (let i = 0; i < seconds * 60; i++) this.step({ steer, ...over });
    return this;
  }
  /** Скользить, пока не накопится seconds. */
  gather(seconds: number, steer = -0.8): this {
    for (let i = 0; i < 180 && this.drift.time < seconds; i++) this.step({ steer });
    return this;
  }
  /** Выровнять руль и дождаться, пока занос кончится. */
  straighten(): this {
    for (let i = 0; i < 90 && this.drift.way !== 0; i++) this.step();
    return this;
  }
}

const slide = (seconds: number) => new Slide().to(BEND_AT - 8).tap(8).gather(seconds);

describe("Вход в занос", () => {
  it("короткое нажатие тормоза в повороте: от 0,08 до 0,30 с", () => {
    const enters = (ticks: number) => new Slide().to(BEND_AT - 8).tap(ticks).drift.way !== 0;
    expect([3, 4].map(enters)).toEqual([false, false]);
    expect([5, 8, 12, 18].map(enters)).toEqual([true, true, true, true]);
    expect([19, 24, 40].map(enters)).toEqual([false, false, false]);
  });

  it("нужны скорость от 55 км/ч, руль от 40% и поворот в ту же сторону", () => {
    const from = (start: number) => new Slide(true, start).to(BEND_AT - 4);
    const slow = from(BEND_AT - 12);
    expect(localVelocity(slow.me.car).forward).toBeLessThan(DRIFT.speed);
    expect(slow.tap(8).drift.way).toBe(0);
    expect(new Slide().to(BEND_AT - 8).tap(8, -0.36).drift.way).toBe(0);
    expect(new Slide().to(BEND_AT - 8).tap(8, 0.8).drift.way).toBe(0);
    expect(new Slide().to(BEND_AT - 8).tap(8, -0.44).drift.way).toBe(-1);
  });

  it("на прямой виляние с тормозом ничего не даёт", () => {
    const car = new Slide(true, 20);
    let steer = 0.8;
    while (car.me.location.s < BEND_AT - 25) {
      car.tap(6, steer);
      car.hold(0.25, steer);
      steer = -steer;
      expect(car.drift.way).toBe(0);
      expect(car.drift.boost).toBe(0);
    }
  });

  it("без флага те же кнопки только тормозят", () => {
    const [off, on] = [false, true].map((drift) => new Slide(drift).to(BEND_AT - 8).tap(8).hold(0.6));
    expect(off.drift.way).toBe(0);
    expect(off.slip).toBeLessThan(8);
    expect(on.slip).toBeGreaterThan(12);
  });

  it("скользит под управляемым углом и держится на дороге", () => {
    const car = slide(1.2);
    expect(car.drift.time).toBeGreaterThanOrEqual(1.2);
    expect(car.slip).toBeGreaterThan(12);
    expect(car.slip).toBeLessThan(35);
    expect(car.me.car.touchingWall).toBe(false);
  });
});

describe("Ускорение за занос", () => {
  it("0,6 с дают первый уровень, 1,2 с — второй, меньше — ничего", () => {
    const got = [0.2, 0.62, 1.22].map((seconds) => {
      const car = slide(seconds).straighten();
      return [car.drift.running, Math.round(car.drift.boost * 100) / 100];
    });
    expect(got).toEqual([[0, 0], [1, 0.7], [2, 1.1]]);
  });

  it("прибавка к тяге и пределу скорости из файла настроек, и столько же секунд", () => {
    const car = slide(1.22).straighten();
    expect(car.drift.push).toMatchObject({ top: 1.12, thrust: 1.3 });
    let ticks = 0;
    while (car.drift.boost > 0) {
      car.step();
      ticks += 1;
    }
    expect(ticks * SIM_DT).toBeCloseTo(1.1, 1);
    expect(car.drift.push).toMatchObject({ top: 1, thrust: 1 });
  });

  it("за один поворот платят один раз", () => {
    const car = slide(0.62).straighten();
    expect(car.drift.running).toBe(1);
    while (car.drift.boost > 0) car.step({ steer: -0.35 });
    car.tap(8).gather(0.7).straighten();
    expect(car.drift.boost).toBe(0);
  });

  it("с нитро и «Шаленством» не складывается: действует сильнейшее", () => {
    const { fighter } = new Slide().me;
    const [low, high] = DRIFT.stages;
    expect(fighter.push(high)).toMatchObject({ top: high.top, thrust: high.thrust });
    fighter.nitro = 1;
    expect(fighter.push(high)).toMatchObject({ top: 1.18, thrust: 1.4 });
    expect(fighter.push(low)).toMatchObject({ top: 1.18, thrust: 1.4 });
    fighter.frenzy = 1;
    expect(fighter.push(high)).toMatchObject({ top: 1.3, thrust: 1.6 });
  });

  it("не тратит заряды и не занимает третий слот", () => {
    const car = slide(1.22);
    const { energy, item } = car.me.fighter;
    car.straighten();
    expect(car.drift.running).toBe(2);
    expect(car.me.fighter.energy).toBeCloseTo(energy, 1);
    expect(car.me.fighter.item).toBe(item);
  });
});

describe("Срыв заноса", () => {
  const spoiled = (what: (car: Slide) => void) => {
    const car = slide(1.22);
    expect(car.drift.level).toBe(2);
    what(car);
    car.step({ steer: -0.8 });
    const now = [car.drift.way, car.drift.time];
    car.straighten();
    return [...now, car.drift.boost];
  };

  it("масло, мина, борт, толчок волны и возврат обнуляют накопленное", () => {
    const zero = [0, 0, 0];
    expect(spoiled((c) => (c.me.fighter.slide = 0.5))).toEqual(zero);
    expect(spoiled((c) => (c.me.fighter.drag = 0.5))).toEqual(zero);
    expect(spoiled((c) => (c.me.fighter.breach = 0.5))).toEqual(zero);
    expect(spoiled((c) => (c.me.car.touchingWall = true))).toEqual(zero);
    expect(spoiled((c) => c.me.gust({ x: c.me.car.x + 2, y: c.me.car.y }, 1))).toEqual(zero);
    expect(spoiled((c) => c.step({ reset: true }))).toEqual(zero);
  });

  it("долгое нажатие тормоза — обычное торможение", () => {
    const car = slide(1.22);
    const before = localVelocity(car.me.car).forward;
    car.hold(0.6, -0.4, { brake: true }).straighten();
    expect(car.drift.boost).toBe(0);
    expect(localVelocity(car.me.car).forward).toBeLessThan(before * 0.75);
  });

  it("вынужденный занос от масла ускорения не даёт", () => {
    const car = new Slide().to(BEND_AT + 6);
    car.me.fighter.slide = 1.15;
    for (let i = 0; i < 80; i++) {
      car.me.fighter.slide = Math.max(car.me.fighter.slide, 0.2);
      car.step({ steer: -0.9, brake: i > 10 && i < 18 });
      expect(car.drift.way).toBe(0);
    }
    expect(car.drift.boost).toBe(0);
  });
});

describe("Дрифт и сеть", () => {
  it("состояние заноса переживает передачу: дальше машины едут одинаково", () => {
    const [a, b] = [slide(0.8), new Slide()];
    const out = new StateWriter();
    a.sim.sync(out);
    b.sim.sync(new StateReader(out.done()));
    expect([b.drift.way, b.drift.level]).toEqual([a.drift.way, a.drift.level]);
    for (const car of [a, b]) car.gather(1.3).straighten();
    expect(b.drift.boost).toBeCloseTo(a.drift.boost, 2);
    expect(b.me.location.s).toBeCloseTo(a.me.location.s, 0);
  });
});

describe("Соперники и дрифт", () => {
  it("лёгкий не дрифтует, средний берёт понятные дуги, сильный — все выбранные места", () => {
    for (const { id: track } of TRACK_KITS) {
      const [easy, normal, hard] = LEVELS.map(({ id }) => botOf(RIVALS[0], id, track).skill.drift ?? []);
      expect(easy).toEqual([]);
      expect(normal).toEqual(spotsFor(track, "plain"));
      expect(normal.length).toBeGreaterThan(0);
      expect(hard).toEqual(DRIFT_SPOTS[track]);
      expect(hard.length).toBeGreaterThan(normal.length);
    }
  });

  const laps = (kit: (typeof TRACK_KITS)[number], def: (typeof CARS)[number], spots: readonly DriftSpot[]) => {
    const sim = new Simulation(kit.track, [{ id: "a", def, grid: { at: -14, offset: 0 } }], { laps: 2, drift: true });
    const [me] = sim.racers;
    const bot = new Bot(kit.routes, { pace: 0.78, line: 0.9, reaction: 0.17, mistakes: 0, longWay: 0, drift: spots }, seeded(3));
    const cmd = createCommands();
    let won = 0;
    let was = 0;
    let touches = 0;
    while (me.race.finish === null && sim.time < 120) {
      bot.drive(me, sim.racers, cmd);
      sim.step([cmd]);
      touches += me.events.filter((e) => e.type === "touch").length;
      if (me.drift.boost > was) won += 1;
      was = me.drift.boost;
    }
    return { time: me.race.laps[1].time, won, touches };
  };

  it("в выбранных местах занос ускоряет круг и не бьёт о борт, а случайно бот в него не попадает", () => {
    for (const kit of TRACK_KITS) {
      for (const def of CARS) {
        const plain = laps(kit, def, []);
        const drifting = laps(kit, def, DRIFT_SPOTS[kit.id]);
        expect(plain.won, `${kit.id} ${def.id}`).toBe(0);
        expect(drifting.won, `${kit.id} ${def.id}`).toBeGreaterThanOrEqual(2);
        expect(drifting.touches, `${kit.id} ${def.id}`).toBeLessThanOrEqual(1);
        expect(drifting.time - plain.time, `${kit.id} ${def.id}`).toBeLessThan(0.05);
      }
    }
  });

  it("настройка заезда доходит до всех машин и сменяется с новым заездом", () => {
    const { track, routes } = TRACK_KITS[0];
    const match = new Match(track, 5, STARTER, routes);
    expect(match.sim.racers.map((r) => r.drift.on)).toEqual([false, false, false, false]);
    match.drift = true;
    match.restart();
    expect(match.sim.racers.map((r) => r.drift.on)).toEqual([true, true, true, true]);
  });
});
