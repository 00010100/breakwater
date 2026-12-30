import { beforeAll, describe, expect, it } from "vitest";
import { BUKSYR, CARS, KASHALOT, SHERSHEN, SKAT } from "../src/game/content/cars";
import { loadoutOf, tuneCar, tuneFront, tuneTrap } from "../src/game/content/upgrades";
import { COMBAT, ROCKET, SHOTGUN, TRAPS } from "../src/game/content/weapons";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { track } from "./helpers";

beforeAll(loadPhysics);

const hold = { ...createCommands(), brake: true };
const fire = { ...hold, fire: true };

/** Выстрел из дробовика по стоящей впереди машине. gap — между бамперами. */
function blast(gap: number, offset = 0, state = { level: 1 as 1 | 2 | 3, alt: false }) {
  const loadout = loadoutOf("shotgun", "oil", { shotgun: state });
  const sim = new Simulation(track, [
    { id: "me", def: SHERSHEN, grid: { at: 10, offset: 0 }, loadout },
    { id: "foe", def: SHERSHEN, grid: { at: 10 + SHERSHEN.length + gap, offset } },
  ]);
  for (let i = 0; i < (COMBAT.lockSeconds + 0.1) / SIM_DT; i++) sim.step([hold, hold]);
  sim.step([fire, hold]);
  const [me, foe] = sim.racers;
  const shot = sim.events.find((e) => e.type === "shot");
  const out = { damage: 100 - foe.fighter.armour, energy: me.fighter.energy, shot, hurt: foe.events.filter((e) => e.type === "hurt"), scored: me.events.filter((e) => e.type === "scored") };
  sim.dispose();
  return out;
}

describe("дробовик", () => {
  it("впритык попадают все три заряда, вдали один, дальше предела ни одного", () => {
    expect(blast(1).damage).toBe(SHOTGUN.damage * SHOTGUN.pellets);
    expect(blast(9).damage).toBe(SHOTGUN.damage);
    expect(blast(SHOTGUN.range + 1).damage).toBe(0);
  });

  it("это одно попадание, а не три, и стоит один заряд", () => {
    const { energy, hurt, scored, shot } = blast(1);
    expect(energy).toBe(COMBAT.energy.start - 1);
    expect(hurt).toHaveLength(1);
    expect(scored).toHaveLength(1);
    expect(shot).toMatchObject({ by: "me" });
  });

  it("мимо машины сбоку не попадает", () => {
    expect(blast(3, 4.5).damage).toBe(0);
  });

  it("кучная настройка достаёт дальше", () => {
    expect(blast(15).damage).toBe(0);
    expect(blast(15, 0, { level: 3, alt: true }).damage).toBeGreaterThanOrEqual(SHOTGUN.damage);
  });
});

describe("броня по машинам", () => {
  const rockets = (armour: number) => Math.ceil(armour / ROCKET.damage);

  it("«Шершня» и «Ската» пробивают две ракеты, «Буксира» и «Кашалота» три", () => {
    expect([SKAT, SHERSHEN, KASHALOT, BUKSYR].map((c) => rockets(c.armour))).toEqual([2, 2, 3, 3]);
  });

  it("полный кузов добавляет 16 брони и ни одну машину не делает неуязвимой", () => {
    for (const car of CARS) {
      const full = tuneCar(car, { engine: 1, tyres: 1, hull: 3 });
      expect(full.armour).toBe(car.armour + 16);
      expect(rockets(full.armour) - rockets(car.armour)).toBeLessThanOrEqual(1);
    }
  });
});

describe("улучшения", () => {
  it("двигатель и шины меняют только своё и понемногу", () => {
    const up = tuneCar(SHERSHEN, { engine: 3, tyres: 3, hull: 1 });
    expect(up.engineAccel / SHERSHEN.engineAccel).toBeCloseTo(1.06, 6);
    expect(up.grip / SHERSHEN.grip).toBeCloseTo(1.08, 6);
    expect(up).toMatchObject({ maxSpeed: SHERSHEN.maxSpeed, armour: SHERSHEN.armour, mass: SHERSHEN.mass });
    expect(tuneCar(SHERSHEN, { engine: 1, tyres: 1, hull: 1 })).toEqual(SHERSHEN);
  });

  it("второй уровень модуля ускоряет перезарядку на 8 %, урон не растёт", () => {
    const two = tuneFront("rocket", { level: 2, alt: true });
    expect(two).toEqual({ ...ROCKET, cooldown: ROCKET.cooldown * 0.92 });
  });

  it("ловушки лежат всю гонку, поэтому их сменная настройка платит перезарядкой: +25 %", () => {
    for (const [id, change] of [["mine", { catch: 2.4 }], ["oil", { width: 4.8 }]] as const) {
      const def = TRAPS[id];
      expect(tuneTrap(id, { level: 3, alt: true })).toEqual({ ...def, ...change, cooldown: def.cooldown * 0.92 * 1.25 });
      expect(tuneTrap(id, { level: 3, alt: false })).toEqual({ ...def, cooldown: def.cooldown * 0.92 });
    }
  });
});
