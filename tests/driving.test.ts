import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { SHERSHEN } from "../src/game/content/cars";
import { clamp, localVelocity } from "../src/game/sim/car";
import { FixedStepLoop } from "../src/game/sim/loop";
import { loadPhysics } from "../src/game/sim/sim";
import { MAIN, pathOf } from "../src/game/sim/track";
import { createCommands } from "../src/game/sim/types";
import { driveLaps, newSim, type Solo, throughButtons, track } from "./helpers";

beforeAll(loadPhysics);

const cmd = (steer = 0, brake = false) => ({ ...createCommands(), steer, brake });
const routes = [MAIN, ...track.branches.map((b) => b.id)];
const returns = (sim: Solo) => sim.race.laps.reduce((n, l) => n + l.returns, 0);
const touches = (sim: Solo) => sim.race.laps.reduce((n, l) => n + l.touches, 0);
const kmh = (sim: Solo) => localVelocity(sim.car).forward * 3.6;

describe("машина", () => {
  it("разгоняется до 80 км/ч примерно за 3,2 с и не быстрее 112 км/ч", () => {
    const sim = newSim();
    let to80 = 0;
    let max = 0;
    for (let i = 0; i < 7 * 60; i++) {
      sim.step(cmd());
      if (!to80 && kmh(sim) >= 80) to80 = sim.time;
      max = Math.max(max, kmh(sim));
    }
    expect(to80).toBeGreaterThan(2.9);
    expect(to80).toBeLessThan(3.5);
    expect(max).toBeLessThanOrEqual(112);
  });

  it("тормоз на повороте доворачивает сильнее и пускает машину в занос", () => {
    const slide = (brake: boolean) => {
      const sim = newSim();
      for (let i = 0; i < 200; i++) sim.step(cmd());
      const before = sim.car.heading;
      let slip = 0;
      for (let i = 0; i < 30; i++) {
        sim.step(cmd(-1, brake));
        const v = localVelocity(sim.car);
        slip = Math.max(slip, Math.abs(Math.atan2(v.lateral, v.forward)));
      }
      return { turn: Math.abs(sim.car.heading - before), slip };
    };
    const gas = slide(false);
    const brake = slide(true);
    expect(brake.turn).toBeGreaterThan(gas.turn * 1.2);
    expect(brake.slip).toBeGreaterThan(gas.slip * 1.5);
  });

  it("руль отвечает быстрее версии 0.2, а перекладка проходит через ноль без остановки", () => {
    const sim = newSim();
    for (let i = 0; i < 240; i++) sim.step(cmd());
    const until = (steer: number, done: () => boolean): number => {
      let ticks = 0;
      while (!done() && ticks < 60) {
        sim.step(cmd(steer));
        ticks += 1;
      }
      return ticks / 60;
    };
    // Было 0,167 с до 90 % команды и 0,117 с обратно в ноль.
    expect(until(1, () => sim.car.steer >= 0.9)).toBeLessThanOrEqual(0.167 * 0.8 + 1e-3);
    until(1, () => sim.car.steer === 1);
    const turned = sim.car.yawRate;
    expect(turned).toBeGreaterThan(0.5);
    // Руль не задерживается в нуле, и кузов тоже.
    const steers: number[] = [];
    until(-1, () => {
      steers.push(sim.car.steer);
      return sim.car.steer <= -0.9;
    });
    expect(steers.every((v, i) => i === 0 || v < steers[i - 1])).toBe(true);
    until(-1, () => sim.car.yawRate < -0.9 * turned);
    until(0, () => false);
    expect(Math.abs(sim.car.steer)).toBe(0);
    expect(Math.abs(localVelocity(sim.car).lateral)).toBeLessThan(0.1);
  });

  it("одни и те же нажатия при 30, 60 и 120 FPS ведут машину одинаково", () => {
    const ends = [30, 60, 120].map((fps) => {
      const sim = newSim();
      let steer = 0;
      const loop = new FixedStepLoop(() => sim.step(cmd(steer)));
      for (let frame = 0; frame < 5 * fps; frame++) {
        // Две секунды прямо, потом по четверти секунды в каждую сторону.
        const beat = Math.floor((frame * 30) / fps) - 60;
        steer = beat < 0 || beat >= 32 ? 0 : beat % 16 < 8 ? 1 : -1;
        loop.advance(1 / fps + (frame === 0 ? 1e-9 : 0));
      }
      return { ...sim.car, time: sim.time };
    });
    expect(ends[0].x).not.toBe(0);
    expect(ends[1]).toEqual(ends[0]);
    expect(ends[2]).toEqual(ends[0]);
  });

  it("после бокового удара возвращает контроль меньше чем за секунду", () => {
    const sim = newSim();
    for (let i = 0; i < 150; i++) sim.step(cmd());
    sim.shove(6);
    expect(Math.abs(localVelocity(sim.car).lateral)).toBeGreaterThan(5);
    for (let i = 0; i < 60; i++) sim.step(cmd());
    expect(Math.abs(localVelocity(sim.car).lateral)).toBeLessThan(0.3);
    expect(kmh(sim)).toBeGreaterThan(50);
  });

  it("борт гасит удар: машина скользит вдоль стены и едет дальше", () => {
    const sim = newSim();
    for (let i = 0; i < 130; i++) sim.step(cmd());
    // Повернуть к стене и отпустить руль.
    for (let i = 0; i < 25; i++) sim.step(cmd(1));
    let hit = false;
    for (let i = 0; i < 90; i++) {
      sim.step(cmd());
      hit ||= sim.car.touchingWall;
    }
    expect(hit).toBe(true);
    expect(sim.race.returns).toBe(0);
    expect(kmh(sim)).toBeGreaterThan(40);
  });
});

describe("три круга подряд", () => {
  it.each(routes)("автопилот, ветка %s: без касаний, круг 30–40 с", (route) => {
    const sim = driveLaps(3, { route });
    expect(sim.race.laps).toHaveLength(3);
    expect(touches(sim)).toBe(0);
    expect(returns(sim)).toBe(0);
    for (const lap of sim.race.laps) {
      expect(lap.time).toBeGreaterThan(30);
      expect(lap.time).toBeLessThan(40);
    }
  });

  it.each(routes)("кнопки с реакцией 170 мс, ветка %s: без застреваний", (route) => {
    const sim = driveLaps(3, { route }, throughButtons(170));
    expect(sim.race.laps).toHaveLength(3);
    expect(returns(sim)).toBe(0);
    expect(touches(sim)).toBeLessThanOrEqual(3);
  });

  it.each(routes)("кнопки без тормоза, ветка %s: бьётся о борта, но не застревает", (route) => {
    const sim = driveLaps(3, { route, neverBrake: true }, throughButtons(170));
    expect(sim.race.laps).toHaveLength(3);
    expect(returns(sim)).toBe(0);
    expect(touches(sim)).toBeGreaterThan(0);
  });

  it("длинная ветка с зарядом дороже короткой на 0,4–0,8 с", () => {
    const lap = (route: string) => driveLaps(2, { route }).race.laps[1].time;
    const extra = lap("long") - lap(MAIN);
    expect(extra).toBeGreaterThan(0.4);
    expect(extra).toBeLessThan(0.8);
  });
});

describe("возврат на трассу", () => {
  it("через 2 с после удара носом в стену ставит машину по ходу движения", () => {
    const sim = newSim();
    // Развернуться поперёк дороги и упереться.
    for (let i = 0; i < 90; i++) sim.step(cmd());
    let returned = 0;
    for (let i = 0; i < 60 * 20 && !returned; i++) {
      const p = track.main.at(sim.location.s);
      const across = Math.atan2(p.ty, -p.tx);
      const diff = Math.atan2(Math.sin(across - sim.car.heading), Math.cos(across - sim.car.heading));
      sim.step(cmd(clamp(diff * 3, -1, 1)));
      if (sim.events.some((e) => e.type === "return")) returned = sim.time;
    }
    expect(returned).toBeGreaterThan(0);
    const p = pathOf(track, sim.location.path).at(sim.location.s);
    expect(Math.sin(sim.car.heading) * p.tx + Math.cos(sim.car.heading) * p.ty).toBeGreaterThan(0.99);
    for (let i = 0; i < 120; i++) sim.step(cmd());
    expect(kmh(sim)).toBeGreaterThan(40);
  });

  it("тормоз на месте не считается застреванием", () => {
    const sim = newSim();
    for (let i = 0; i < 60; i++) sim.step(cmd());
    for (let i = 0; i < 60 * 6; i++) sim.step(cmd(0, true));
    expect(sim.race.returns).toBe(0);
  });

  it("не даёт прогресса: возвраты подряд не двигают машину вперёд", () => {
    const sim = driveLaps(1);
    const driver = new Driver(track, SHERSHEN);
    const c = createCommands();
    for (let i = 0; i < 600; i++) {
      driver.drive(sim.car, sim.location, c);
      sim.step(c);
    }
    const { nextGate } = sim.race;
    sim.step({ ...cmd(), reset: true });
    const first = sim.location.progress;
    for (let i = 0; i < 20; i++) sim.step({ ...cmd(), reset: true });
    expect(sim.location.progress).toBeCloseTo(first, 0);
    expect(sim.race.nextGate).toBe(nextGate);
  });
});

describe("финиш задом наперёд", () => {
  it("разворот на трассе и повторное пересечение линии не дают круг", () => {
    const sim = newSim();
    const c = createCommands();
    const drive = (dir: 1 | -1, until: () => boolean) => {
      for (let i = 0; i < 60 * 40 && !until(); i++) {
        const goal = track.main.at(sim.location.s + dir * 9);
        const want = Math.atan2(goal.x - sim.car.x, goal.y - sim.car.y) - sim.car.heading;
        const diff = Math.atan2(Math.sin(want), Math.cos(want));
        c.steer = clamp(diff * 2, -1, 1);
        c.brake = Math.abs(diff) > 0.6 && localVelocity(sim.car).forward > 6;
        sim.step(c);
      }
      expect(until()).toBe(true);
    };
    const { length } = track.main;
    const s = () => sim.location.progress;
    drive(1, () => sim.race.lap === 1 && s() > 25 && s() < 100);
    drive(-1, () => s() > length - 60 && s() < length - 20);
    expect(sim.wrongWay).toBe(true);
    drive(1, () => s() > 25 && s() < 100);
    expect(sim.race.lap).toBe(1);
    expect(sim.race.laps).toHaveLength(0);
  });
});

describe("фиксированный шаг", () => {
  it("одинаковый результат при 30, 60 и 120 кадрах в секунду", () => {
    const run = (fps: number) => {
      const sim = newSim();
      const driver = new Driver(track, SHERSHEN);
      const press = throughButtons(100);
      const c = createCommands();
      const loop = new FixedStepLoop(() => {
        if (sim.tick >= 60 * 40) return;
        driver.drive(sim.car, sim.location, c);
        sim.step(press(c));
      });
      for (let i = 0; i < fps * 41; i++) loop.advance(1 / fps);
      expect(sim.tick).toBe(60 * 40);
      return { car: sim.car, race: sim.race };
    };
    const base = run(60);
    expect(base.race.laps).toHaveLength(1);
    expect(run(30)).toEqual(base);
    expect(run(120)).toEqual(base);
  });
});

/** Точка внутри замкнутой ломаной. */
const inside = (pts: { x: number; y: number }[], x: number, y: number) => {
  let odd = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > y !== b.y > y && x < a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)) odd = !odd;
  }
  return odd;
};

describe("случайный ввод", () => {
  it("за 10 минут машина ни разу не оказывается за стеной", () => {
    const [left, right, ...islands] = track.walls;
    const sim = newSim();
    let seed = 11;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let steer = 0;
    let brake = false;
    let outside = 0;
    for (let i = 0; i < 10 * 60 * 60; i++) {
      if (i % 20 === 0) {
        steer = clamp(Math.round(rand() * 3 - 1.5), -1, 1);
        brake = rand() < 0.15;
      }
      sim.step(cmd(steer, brake));
      const { x, y } = sim.car;
      const onRoad =
        inside(right.points, x, y) &&
        !inside(left.points, x, y) &&
        !islands.some((w) => inside(w.points, x, y));
      if (!onRoad) outside++;
    }
    expect(sim.time).toBeCloseTo(600, 3);
    expect(outside).toBe(0);
  });
});
