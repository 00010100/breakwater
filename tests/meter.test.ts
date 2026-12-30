import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { SHERSHEN } from "../src/game/content/cars";
import { Meter, wallSeconds } from "../src/game/meter";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { track } from "./helpers";

beforeAll(loadPhysics);

describe("замеры заезда", () => {
  it("аккуратный круг: борта нет, скорость ушла на тормоз и повороты", () => {
    const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: -14, offset: 0 } }]);
    const meter = new Meter(sim);
    const driver = new Driver(track, SHERSHEN);
    const cmd = createCommands();
    const [car] = sim.racers;
    while (car.race.laps.length < 1) {
      driver.drive(car.car, car.location, cmd);
      sim.step([cmd]);
      meter.watch([cmd]);
    }
    const { scrapes, lost } = meter.report("a");
    expect(scrapes).toEqual([]);
    expect(lost.wall).toBe(0);
    expect(lost.brake).toBeGreaterThan(10);
    expect(lost.brake).toBeGreaterThan(lost.corner);
  });

  it("удар о борт: серия, время и скорость до и после", () => {
    const sim = new Simulation(track, [{ id: "a", def: SHERSHEN, grid: { at: -14, offset: 0 } }]);
    const meter = new Meter(sim);
    let on = 0;
    for (let i = 0; i < 300; i++) {
      sim.step([{ ...createCommands(), steer: i > 130 && i < 155 ? 1 : 0 }]);
      meter.watch();
      on += sim.racers[0].car.touchingWall ? 1 : 0;
    }
    const report = meter.report("a");
    expect(report.scrapes.length).toBeGreaterThan(0);
    expect(wallSeconds(report)).toBeCloseTo(on / 60, 6);
    expect(report.scrapes[0].before).toBeGreaterThan(15);
    expect(report.lost.wall).toBeGreaterThan(0);
  });

  it("урон, починка и ракеты сходятся с бронёй", () => {
    const sim = new Simulation(track, [
      { id: "back", def: SHERSHEN, grid: { at: 10, offset: 0 } },
      { id: "front", def: SHERSHEN, grid: { at: 30, offset: 0 } },
    ]);
    const meter = new Meter(sim);
    const hold = { ...createCommands(), brake: true };
    for (let i = 0; i < 60 * 12; i++) {
      const fire = i === 200 || i === 400;
      sim.step([{ ...hold, fire }, hold]);
      meter.watch([hold, hold]);
    }
    const back = meter.report("back");
    const front = meter.report("front");
    expect(back.rockets).toEqual({ fired: 2, hit: 2, blocked: 0, breached: front.repaired > 0 ? 1 : 0 });
    expect(back.dealt).toBe(front.taken);
    expect(front.taken - front.repaired).toBe(sim.racers[1].fighter.maxArmour - sim.racers[1].fighter.armour);
  });
});
