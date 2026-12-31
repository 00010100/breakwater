import { beforeAll, describe, expect, it } from "vitest";
import { WALL } from "../src/game/content/cars";
import { localVelocity, THROTTLE_SECONDS } from "../src/game/sim/car";
import { loadPhysics, SIM_DT } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { newSim, type Solo } from "./helpers";

beforeAll(loadPhysics);

const gas = createCommands();
const speed = (sim: Solo) => localVelocity(sim.car).forward;
const run = (sim: Solo, seconds: number, cmd = gas) => {
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) sim.step(cmd);
};
/** Борт, которого касается машина. Дорога при этом прямая и свободная: видно только правило. */
const lean = (sim: Solo, on: boolean, wall = 1) => sim.racer.onWall(wall, on);

/** Разогнаться и seconds секунд тереться о борт. */
const rubbed = (seconds: number, walls = [1]) => {
  const sim = newSim();
  run(sim, 2.5);
  for (const w of walls) lean(sim, true, w);
  run(sim, seconds);
  for (const w of walls) lean(sim, false, w);
  return sim;
};
const clean = (seconds: number) => {
  const sim = newSim();
  run(sim, 2.5 + seconds);
  return speed(sim);
};

describe("борт", () => {
  it("касание короче 0,25 с скорости не стоит", () => {
    for (const seconds of [0.1, 0.15, 0.24]) expect(speed(rubbed(seconds))).toBe(clean(seconds));
  });

  it("секунда трения стоит заметно дороже касания", () => {
    const lost = (clean(1) - speed(rubbed(1))) * 3.6;
    // Три четверти секунды без 60 % тяги и с трением 0,65.
    expect(lost).toBeGreaterThan(30);
    expect(lost).toBeLessThan(55);
  });

  it("две стены сразу трут как одна", () => {
    expect(speed(rubbed(1, [1, 2]))).toBe(speed(rubbed(1)));
  });

  it("стык секций серию не прерывает, а настоящий отрыв прерывает", () => {
    const joint = (gap: number) => {
      const sim = rubbed(0.2);
      run(sim, gap);
      lean(sim, true);
      run(sim, 0.2);
      return sim;
    };
    expect(joint(WALL.gapSeconds - SIM_DT).car.scrape).toBeCloseTo(0.4, 1);
    expect(speed(joint(WALL.gapSeconds - SIM_DT))).toBeLessThan(clean(0.4 + WALL.gapSeconds) - 0.5);
    expect(joint(WALL.gapSeconds + 2 * SIM_DT).car.scrape).toBeCloseTo(0.2, 1);
  });

  it("оторвалась от борта — тяга сразу полная", () => {
    const sim = rubbed(1);
    const before = speed(sim);
    // Такт, в котором борт отпустил машину, она ещё трётся. Следующий уже свободный.
    sim.step(gas);
    const free = speed(sim);
    expect(sim.car.touchingWall).toBe(false);
    sim.step(gas);
    const same = newSim();
    while (speed(same) < free) same.step(gas);
    const at = speed(same);
    same.step(gas);
    expect(before).toBeGreaterThan(free);
    expect(speed(sim) - free).toBeCloseTo(speed(same) - at, 2);
  });
});

describe("тяга после тормоза", () => {
  it("тормоз отключает её, отпускание возвращает за 0,15 с", () => {
    const sim = newSim();
    run(sim, 2.5);
    sim.step({ ...gas, brake: true });
    expect(sim.car.throttle).toBe(0);
    const ticks = Math.round(THROTTLE_SECONDS / SIM_DT);
    const steps = Array.from({ length: ticks + 1 }, () => {
      sim.step(gas);
      return sim.car.throttle;
    });
    steps.slice(0, ticks).forEach((t, i) => expect(t).toBeCloseTo((i + 1) / ticks, 6));
    expect(steps[ticks]).toBe(1);
  });
});
