import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { BUKSYR, type CarDef, KASHALOT, SHERSHEN, SKAT } from "../src/game/content/cars";
import { tuneCar } from "../src/game/content/upgrades";
import { launchAt } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { Simulation } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { KITS, median, num, onKeys, table } from "./bench";

// Отклик руля: версия 0.2 против 0.3 на одних и тех же нажатиях.

/** Нажатие в проверке, такты: 250 мс. */
const PULSE = 15;

/** Та же машина с рулём версии 0.2. */
const before = (def: CarDef): CarDef => ({ ...def, steerIn: def.steerIn * 0.8, steerOut: def.steerOut * 0.75 });
const versions = (def: CarDef) => [["0.2", before(def)], ["0.3", def]] as const;
const CARS = [
  ["Шершень", SHERSHEN],
  ["Скат, всё III", tuneCar(SKAT, { engine: 3, tyres: 3, hull: 3 })],
  ["Буксир", BUKSYR],
  ["Кашалот", KASHALOT],
] as const;

/** Поворот на 250 мс, потом руль прямо, а с flip сразу в другую сторону. */
function pulse(def: CarDef, kmh: number, flip: boolean) {
  const sim = new Simulation(KITS[1].track, [{ id: "a", def, grid: { at: 20, offset: 0 } }]);
  const [racer] = sim.racers;
  launchAt(racer, kmh / 3.6);
  const { x, y, heading } = racer.car;
  const [ax, ay] = [Math.cos(heading), -Math.sin(heading)];
  const cmd = createCommands();
  const out = { full: 0, straight: 0, through: 0, angle: 0, aside: 0, calm: 0 };
  const pressed = flip ? 2 * PULSE : PULSE;
  for (let tick = 1; tick <= 75; tick++) {
    cmd.steer = tick <= PULSE ? 1 : tick <= pressed ? -1 : 0;
    sim.step([cmd]);
    const { car } = racer;
    const since = (tick - PULSE) / 60;
    if (!out.full && car.steer >= 0.9) out.full = tick / 60;
    if (since > 0 && !out.straight && car.steer <= 0) out.straight = since;
    if (since > 0 && !out.through && car.yawRate <= 0) out.through = since;
    out.angle = Math.max(out.angle, (Math.abs(car.heading - heading) * 180) / Math.PI);
    if (tick === 60) out.aside = Math.abs((car.x - x) * ax + (car.y - y) * ay);
    // Успокоилась: кузов почти не вращается и не скользит вбок.
    if (tick > pressed && (Math.abs(car.yawRate) > 0.03 || Math.abs(localVelocity(car).lateral) > 0.25)) out.calm = (tick - pressed) / 60;
  }
  sim.dispose();
  return out;
}

/** Пять чистых кругов одним пилотом: клавиши и задержка 0,1 с, два запаса в поворотах. */
function laps(track: (typeof KITS)[number], def: CarDef) {
  const times: number[] = [];
  let presses = 0;
  let touches = 0;
  for (const pace of [0.85, 0.95]) {
    const sim = new Simulation(track.track, [{ id: "a", def, grid: { at: -14, offset: 0 } }]);
    const pilot = new Bot(track.routes, { pace, line: 0.9, reaction: 0.1, mistakes: 0, longWay: 0 }, seeded(1));
    const press = onKeys(0.1);
    const cmd = createCommands();
    const [racer] = sim.racers;
    let was = 0;
    while (racer.race.laps.length < 5 && sim.time < 300) {
      pilot.drive(racer, sim.racers, cmd);
      const c = press(cmd);
      sim.step([c]);
      if (c.steer !== was && c.steer !== 0) presses += 1;
      was = c.steer;
    }
    times.push(...racer.race.laps.map((l) => l.time));
    touches += racer.race.laps.reduce((sum, l) => sum + l.touches, 0);
    sim.dispose();
  }
  return { times, presses, touches };
}

export function steer(): void {
  console.log("### Руль: нажатие 250 мс и сразу в другую сторону\n");
  table(
    ["Машина", "км/ч", "Версия", "Руль до 90 %, с", "Руль в ноль, с", "Кузов через ноль, с", "Угол, °", "Вбок за 1 с, м", "Успокоилась, с"],
    CARS.flatMap(([name, def]) =>
      [60, 90, 110].flatMap((kmh) =>
        versions(def).map(([version, d]) => {
          const once = pulse(d, kmh, false);
          const twice = pulse(d, kmh, true);
          return [name, kmh, version, num(once.full, 3), num(once.straight, 3), num(twice.through, 3), num(once.angle, 1), num(once.aside), num(once.calm)];
        }),
      ),
    ),
  );
  console.log("### Пять кругов без соперников, один пилот, два запаса в поворотах\n");
  table(
    ["Трасса", "Машина", "Версия", "Медиана круга, с", "Лучший, с", "Поправок рулём", "Касаний борта"],
    KITS.flatMap((kit) =>
      CARS.slice(0, 3).flatMap(([name, def]) =>
        versions(def).map(([version, d]) => {
          const { times, presses, touches } = laps(kit, d);
          return [kit.name, name, version, num(median(times)), num(Math.min(...times)), presses, touches];
        }),
      ),
    ),
  );
}
