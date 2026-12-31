import { beforeAll, describe, expect, it } from "vitest";
import { SHERSHEN } from "../src/game/content/cars";
import { ITEMS } from "../src/game/content/items";
import { tuneCar, tuneFront } from "../src/game/content/upgrades";
import { ROCKET, type RocketDef, TRAPS } from "../src/game/content/weapons";
import { launchAt } from "../src/game/meter";
import { countShots, noShots } from "../src/game/shots";
import { FixedStepLoop } from "../src/game/sim/loop";
import { loadPhysics, SIM_DT } from "../src/game/sim/sim";
import { incoming, threatsTo } from "../src/game/sim/threats";
import { locate } from "../src/game/sim/track";
import { createCommands, type SimEvent } from "../src/game/sim/types";
import { flying, hold, Shooting, speedway, track } from "./helpers";

beforeAll(loadPhysics);

const { interceptor } = ITEMS;
const { mine } = TRAPS;
const gas = createCommands();
const fire = { ...hold, fire: true };
const boost = { ...hold, boost: true };
const trap = { ...hold, trap: true };
const hurts = (events: readonly SimEvent[]) => events.filter((e) => e.type === "hurt");
const noseOf = SHERSHEN.length / 2;

describe("дальность ракет", () => {
  /** Пуск вперёд по пустой прямой: сколько пролетела и сколько жила. */
  const flight = (def: RocketDef) => {
    const range = new Shooting([{ at: 20 }]);
    const [car] = range.cars;
    car.fighter.loadout = { ...car.fighter.loadout, front: def };
    range.step(fire);
    const from = car.car.x;
    let far = 0;
    let ticks = 0;
    while (range.rockets.length > 0) {
      far = range.rockets[0].x - from;
      range.step();
      ticks += 1;
    }
    expect(range.sim.events).toContainEqual(expect.objectContaining({ type: "blast", hit: false }));
    expect(car.fighter.armour).toBe(100);
    return { far, seconds: ticks * SIM_DT };
  };

  it("гаражная летит 180 м, дальняя 260 м, обе прямо и без выбранной цели", () => {
    const usual = flight(ROCKET);
    expect(usual.far).toBeGreaterThan(178);
    expect(usual.far).toBeLessThanOrEqual(180 + noseOf);
    expect(usual.seconds).toBeCloseTo((180 + noseOf) / 72, 1);
    const far = tuneFront("rocket", { level: 3, alt: true }) as RocketDef;
    expect(far).toMatchObject({ speed: 80, range: 260, life: 4, assist: 0, damage: 50 });
    expect(flight(far).far).toBeGreaterThan(258);
  });

  it("исчезает и по времени, если путь ещё не кончился", () => {
    expect(flight({ ...ROCKET, range: 1000 }).seconds).toBeCloseTo(3, 1);
  });

  it("на прямой догоняет машину на 112 км/ч с отрывом 100 м", () => {
    const range = new Shooting([{ at: 20 }, { at: 120 }]);
    const def = { ...SHERSHEN };
    launchAt(range.cars[1], def.maxSpeed);
    range.sim.arsenal.aim();
    expect(range.cars[0].aim?.target).toBe(range.cars[1]);
    const time = range.sim.time;
    const log = range.until(() => hurts(range.cars[1].events).length > 0, 4, fire, gas);
    expect(hurts(log[1])).toHaveLength(1);
    expect(range.sim.time - time).toBeGreaterThan(2);
    expect(range.sim.time - time).toBeLessThan(2.6);
  });

  it("две ракеты пробивают 100 брони, три — 116", () => {
    for (const [levels, need] of [[1, 2], [3, 3]] as const) {
      const range = new Shooting([{ at: 20 }, { at: 60, def: tuneCar(SHERSHEN, { engine: 1, tyres: 1, hull: levels }) }]);
      const [shooter, target] = range.cars;
      let shots = 0;
      let breached = false;
      while (!breached && shots < 5) {
        Object.assign(shooter.fighter, { energy: 3 });
        shooter.fighter.cooldown.front = 0;
        shots += 1;
        const log = range.until(() => hurts(target.events).length > 0, 2, fire);
        breached = hurts(log[1]).some((e) => e.type === "hurt" && e.result === "breach");
      }
      expect(shots).toBe(need);
    }
  });

  it("поправка на старте не больше 5 градусов", () => {
    const aimAt = (offset: number) => new Shooting([{ at: 320 }, { at: 370, offset }]).cars[0].aim;
    expect(aimAt(4)!.heading - Math.PI / 2).toBeCloseTo(Math.atan2(4, 50), 2);
    // Чуть дальше конуса ракета всё ещё заденет кузов, но довернёт лишь на 5°.
    expect(Math.abs(aimAt(-4.9)!.heading - Math.PI / 2)).toBeLessThanOrEqual((5 * Math.PI) / 180 + 1e-6);
    expect(aimAt(7)).toBeNull();
  });
});

describe("перехватчик", () => {
  const armed = (spots: ConstructorParameters<typeof Shooting>[0], road = speedway) => {
    const range = new Shooting(spots, road);
    range.cars[0].fighter.item = "interceptor";
    return range;
  };

  it("запускается без цели и захватывает ту, что появилась через секунду", () => {
    const range = armed([{ at: 20 }, { at: 250 }]);
    range.step(boost);
    expect(range.cars[0].fighter.item).toBeNull();
    const [rocket] = range.rockets;
    expect(rocket).toMatchObject({ seeker: true, homing: null });
    range.until(() => false, 1);
    // Дальше 150 м он цель ещё не видит.
    expect(250 - 20 - (rocket.x - range.cars[0].car.x)).toBeGreaterThan(150);
    expect(rocket.homing).toBeNull();
    const log = range.until(() => rocket.homing !== null, 1);
    expect(rocket.homing).toBe(range.cars[1]);
    expect(hurts(log[1])).toEqual([]);
    const end = range.until(() => range.rockets.length === 0, 5);
    expect(hurts(end[1])).toEqual([expect.objectContaining({ cause: "interceptor", damage: 40 })]);
  });

  it("берёт ближайшую в секторе 30 градусов и доворачивает не быстрее 42 градусов в секунду", () => {
    const range = armed([{ at: 20 }, { at: 60, offset: 5 }, { at: 110, offset: -4 }]);
    range.step(boost);
    const [rocket] = range.rockets;
    expect(rocket.homing).toBe(range.cars[1]);
    let was = rocket.heading;
    while (range.rockets.length > 0) {
      range.step();
      expect(Math.abs(rocket.heading - was)).toBeLessThanOrEqual(interceptor.turn * SIM_DT + 1e-9);
      was = rocket.heading;
    }
    expect(range.cars[1].fighter.armour).toBe(60);
    // Сбоку за пределами сектора её не видно.
    const wide = armed([{ at: 20 }, { at: 26, offset: 6 }]);
    expect(wide.cars[0].mark).toBeNull();
  });

  it("стена закрывает цель, встречная прямая и финишировавшие не захватываются", () => {
    // Две прямые стадиона идут навстречу друг другу, между ними борта.
    const range = armed([{ at: 20 }, { at: 1500 }]);
    range.step(boost);
    const [rocket] = range.rockets;
    range.until(() => {
      expect(rocket.homing).toBeNull();
      return range.rockets.length === 0;
    });
    const near = armed([{ at: 20 }, { at: 60 }, { at: 100 }]);
    near.cars[1].race.finish = near.cars[1].race.time;
    near.step(boost);
    expect(near.rockets[0].homing).toBe(near.cars[2]);
    const log = near.until(() => near.rockets.length === 0);
    expect(hurts(log[1])).toEqual([]);
    expect(hurts(log[2])).toHaveLength(1);
  });

  it("цель финишировала в полёте: ракета теряет её и летит дальше", () => {
    const range = armed([{ at: 20 }, { at: 90 }]);
    range.step(boost);
    const [rocket] = range.rockets;
    expect(rocket.homing).toBe(range.cars[1]);
    range.cars[1].race.finish = range.cars[1].race.time;
    range.step();
    expect(rocket.homing).toBeNull();
    const log = range.until(() => range.rockets.length === 0);
    expect(hurts(log[1])).toEqual([]);
  });

  it("на шпильке уходит в борт: за дорогой не следует и назад не разворачивается", () => {
    // Цель за шпилькой Терминала, ракета идёт по прямой к повороту.
    const range = armed([{ at: 95 }, { at: 200 }], track);
    range.step(boost);
    const log = range.until(() => range.rockets.length === 0);
    expect(hurts(log[1])).toEqual([]);
    // А машину, которая входит в пологую дугу, доворот достаёт.
    const bend = armed([{ at: 552 }, { at: 592 }], track);
    bend.step(boost);
    expect(bend.rockets[0].homing).toBe(bend.cars[1]);
    expect(hurts(bend.until(() => bend.rockets.length === 0)[1])).toHaveLength(1);
  });
});

describe("мина против ракеты", () => {
  /** Ракета летит в неподвижную машину сзади. lay — за сколько тактов до попадания машина бросает мину. */
  const duel = (lay: number, own = false) => {
    const setup = () => new Shooting([{ at: 20, trap: "mine" }, { at: 80, trap: "mine" }]);
    const plain = setup();
    plain.step(fire);
    let hit = 1;
    while (hurts(plain.cars[1].events).length === 0) {
      plain.step();
      hit += 1;
    }
    const range = setup();
    const shots = noShots();
    const log: SimEvent[] = [];
    const world: string[] = [];
    for (let tick = 1; tick <= hit + 90; tick++) {
      const cast = tick === hit - lay;
      range.step(tick === 1 ? fire : hold, cast && !own ? trap : hold);
      if (cast && own) range.sim.arsenal.traps.push({ ...mineAt(range, 60), owner: "car0" });
      log.push(...range.cars[1].events);
      world.push(...range.sim.events.map((e) => e.type));
      countShots(shots, "car0", range.cars[0].events, range.sim.events);
    }
    return { log, world, shots, range };
  };
  const mineAt = (range: Shooting, at: number) => {
    const { x, y } = speedway.main.offsetPoint(at, 0);
    return { id: 500, def: mine, owner: "car1", x, y, z: 0, heading: Math.PI / 2, location: locate(range.sim.track, x, y), halfWidth: mine.radius, age: 0 };
  };

  it("мина за такт до попадания и раньше ловит ракету, урона нет никому", () => {
    for (const lay of [1, 2, 5, 20]) {
      const { log, world, shots, range } = duel(lay);
      expect(hurts(log), `за ${lay}`).toEqual([]);
      expect(log).toContainEqual({ type: "intercept", from: "car0" });
      expect(world).toContain("intercept");
      expect(range.sim.arsenal.traps).toEqual([]);
      expect(range.cars.map((r) => r.fighter.armour)).toEqual([100, 100]);
      expect(shots).toMatchObject({ fired: 1, caught: 1, hit: 0, walls: 0, spent: 0, blocked: 0 });
    }
  });

  it("мина после попадания урон не отменяет и остаётся лежать", () => {
    const { log, range } = duel(-1);
    expect(hurts(log)).toHaveLength(1);
    expect(range.sim.arsenal.traps).toHaveLength(1);
  });

  it("в тот же такт решает, что ракета встретит раньше: мину за бампером или сам бампер", () => {
    const { log, range } = duel(0);
    // Ракета за этот такт проходит 1,2 м. Из зоны мины она уже вышла или ещё нет — третьего не дано.
    const caught = log.some((e) => e.type === "intercept");
    expect(hurts(log)).toHaveLength(caught ? 0 : 1);
    expect(range.sim.arsenal.traps).toHaveLength(caught ? 0 : 1);
  });

  it("на одном расстоянии с кузовом первой считается мина", () => {
    const range = new Shooting([{ at: 20 }, { at: 80, trap: "mine" }]);
    const bomb = mineAt(range, 80 - noseOf - ROCKET.radius + mine.catch);
    range.sim.arsenal.traps.push(bomb);
    range.sim.arsenal.rockets.push(flying(range.cars[0]));
    const log = range.until(() => range.rockets.length === 0);
    expect(hurts(log[1])).toEqual([]);
    expect(log[1]).toContainEqual({ type: "intercept", from: "car0" });
  });

  it("свою мину ракета не замечает, чужая старая ловит, одна мина — одна ракета", () => {
    const own = duel(20, true);
    expect(hurts(own.log)).toHaveLength(1);
    const range = new Shooting([{ at: 20 }, { at: 90 }, { at: 300 }]);
    range.sim.arsenal.traps.push({ ...mineAt(range, 50), owner: "car2", age: 60 });
    for (const [armour, left] of [[100, 0], [50, 0]]) {
      range.cars[0].fighter.cooldown.front = 0;
      range.step(fire);
      range.until(() => range.rockets.length === 0);
      expect(range.cars[1].fighter.armour).toBe(armour);
      expect(range.sim.arsenal.traps).toHaveLength(left);
    }
  });

  it("поставленная на ходу мина прикрывает машину, которая едет", () => {
    const range = new Shooting([{ at: 20 }, { at: 80, trap: "mine" }]);
    for (const r of range.cars) launchAt(r, 28);
    range.sim.arsenal.aim();
    range.step({ ...gas, fire: true }, gas);
    range.until(() => incoming(range.sim.track, range.rockets, range.cars[1])[0]?.eta! < 0.5, 3, gas, gas);
    range.step(gas, { ...gas, trap: true });
    const log = range.until(() => range.rockets.length === 0, 3, gas, gas);
    expect(log[1]).toContainEqual({ type: "intercept", from: "car0" });
    expect(range.cars[1].fighter.armour).toBe(100);
  });

  it("при 30, 60 и 120 FPS исход один и тот же", () => {
    const ends = [30, 60, 120].map((fps) => {
      const range = new Shooting([{ at: 20 }, { at: 80, trap: "mine" }, { at: 130 }]);
      for (const r of range.cars) launchAt(r, 26);
      let frame = 0;
      const seen: string[] = [];
      const loop = new FixedStepLoop(() => {
        const at = (from: number) => frame >= from * fps && frame < from * fps + fps / 30;
        range.step({ ...gas, fire: at(0) }, { ...gas, trap: at(0.4), fire: at(0.8) }, gas);
        seen.push(...range.sim.events.map((e) => e.type));
      });
      for (; frame < 4 * fps; frame++) loop.advance(1 / fps + (frame === 0 ? 1e-9 : 0));
      return { seen, cars: range.cars.map((r) => ({ ...r.car, armour: r.fighter.armour })) };
    });
    expect(ends[0].seen).toContain("intercept");
    expect(ends[1]).toEqual(ends[0]);
    expect(ends[2]).toEqual(ends[0]);
  });
});

describe("предупреждение", () => {
  it("о прямой ракете предупреждает, только если она заденет кузов, и знает, когда", () => {
    const range = new Shooting([{ at: 20 }, { at: 92 }, { at: 92, offset: 5 }]);
    range.step(fire);
    const [threat] = threatsTo(range.sim, range.cars[1]);
    expect(threat).toMatchObject({ flying: true, homing: false });
    expect(threat.eta).toBeCloseTo((72 - noseOf) / ROCKET.speed, 1);
    expect(incoming(range.sim.track, range.rockets, range.cars[2])).toEqual([]);
    let last = threat.eta!;
    while (range.rockets.length > 0) {
      range.step();
      const [now] = incoming(range.sim.track, range.rockets, range.cars[1]);
      if (now) expect(now.eta!).toBeLessThan((last = Math.min(last, now.eta! + 1e-6)) + 1e-6);
    }
    expect(last).toBeLessThan(0.05);
  });

  it("опаснее та, что ударит раньше, а не та, что ближе; улетающая и та, что за стеной, не угрожают", () => {
    const range = new Shooting([{ at: 20 }, { at: 92 }]);
    range.step(fire);
    const [rocket] = range.rockets;
    const me = range.cars[1];
    const { heading, x, y } = me.car;
    const behind = (id: number, metres: number, speed: number, turn = 0): typeof rocket => ({
      ...rocket, id, def: { ...rocket.def, speed }, heading: heading + turn, x: x - Math.sin(heading) * metres, y: y - Math.cos(heading) * metres, left: 200, life: 5,
    });
    const own = Math.hypot(me.car.vx, me.car.vy);
    const ids = (rockets: (typeof rocket)[]) => incoming(range.sim.track, rockets, me).map((t) => t.id);
    expect(ids([behind(1, 20, own + 10), behind(2, 30, own + 60)])).toEqual([2, 1]);
    expect(ids([behind(3, 20, own + 60, Math.PI)])).toEqual([]);
    expect(ids([{ ...behind(4, 0, own + 60, Math.PI / 2), x: x - Math.sin(heading + Math.PI / 2) * 40, y: y - Math.cos(heading + Math.PI / 2) * 40 }])).toEqual([]);
  });

  it("перехватчик предупреждает свою цель, остальных нет", () => {
    const range = new Shooting([{ at: 20 }, { at: 90 }, { at: 90, offset: 6 }]);
    range.cars[0].fighter.item = "interceptor";
    range.step(boost);
    const target = range.rockets[0].homing!;
    const other = range.cars.slice(1).find((r) => r !== target)!;
    expect(incoming(range.sim.track, range.rockets, target)[0]).toMatchObject({ homing: true, flying: true });
    expect(incoming(range.sim.track, range.rockets, other)).toEqual([]);
  });
});
