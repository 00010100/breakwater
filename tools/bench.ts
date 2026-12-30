import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { buildRoutes, type Route } from "../src/game/ai/route";
import type { CarDef } from "../src/game/content/cars";
import { TRACKS } from "../src/game/content/tracks";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { buildTrack, type Track } from "../src/game/sim/track";
import { type Commands, createCommands } from "../src/game/sim/types";

// Общее для замеров: собранные трассы, один заезд без соперников и печать таблиц.

export interface Kit {
  id: string;
  name: string;
  track: Track;
  routes: readonly Route[];
}

await loadPhysics();
export const KITS: readonly Kit[] = await Promise.all(
  TRACKS.map(async (info) => {
    const track = buildTrack(await info.load());
    return { id: info.id, name: info.name, track, routes: buildRoutes(track) };
  }),
);

/** Проехать круги одному. Возвращает время каждого круга. */
export function soloLaps({ track, routes }: Kit, def: CarDef, pace: number, line: number, laps = 2, longWay = 0): number[] {
  const sim = new Simulation(track, [{ id: "solo", def, grid: { at: -14, offset: 0 } }]);
  const bot = new Bot(routes, { pace, line, reaction: 0.1, mistakes: 0, longWay }, seeded(1));
  const cmd: Commands = createCommands();
  const [car] = sim.racers;
  while (car.race.laps.length < laps && sim.time < 90 * laps) {
    bot.drive(car, sim.racers, cmd);
    sim.step([cmd]);
  }
  sim.dispose();
  return car.race.laps.map((l) => l.time);
}

/** Водитель на клавишах: руль только до упора или прямо, нажатия доходят с задержкой. */
export function onKeys(seconds: number): (c: Commands) => Commands {
  const queue: Commands[] = [];
  const delay = Math.round(seconds * 60);
  return (c) => {
    queue.push({ ...c, steer: Math.abs(c.steer) < 0.3 ? 0 : Math.sign(c.steer) });
    return queue.length > delay ? queue.shift()! : createCommands();
  };
}

/** Реакция опытного игрока на клавишах, секунды: он знает трассу и поворот видит заранее. */
const EXPERT_DELAY = 0.1;

/**
 * Чистый круг опытного игрока. Живого тестера здесь нет, поэтому его заменяет
 * водитель на клавишах: из всех кругов без касаний борта берётся самый быстрый.
 */
export function referenceLap({ track, routes }: Kit, def: CarDef): number {
  let best = Infinity;
  for (let pace = 0.7; pace < 1.12; pace += 0.05) {
    const sim = new Simulation(track, [{ id: "solo", def, grid: { at: -14, offset: 0 } }]);
    const bot = new Bot(routes, { pace, line: 0.9, reaction: 0.1, mistakes: 0, longWay: 0 }, seeded(1));
    const press = onKeys(EXPERT_DELAY);
    const cmd = createCommands();
    const [car] = sim.racers;
    while (car.race.laps.length < 3 && sim.time < 160) {
      bot.drive(car, sim.racers, cmd);
      sim.step([press(cmd)]);
    }
    for (const l of car.race.laps.slice(1)) if (l.touches === 0) best = Math.min(best, l.time);
    sim.dispose();
  }
  return best;
}

export const median = (list: readonly number[]): number => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
export const num = (x: number, digits = 2): string => x.toFixed(digits).replace(".", ",");

/** Таблица для вставки в документ. */
export function table(head: readonly string[], rows: readonly (readonly (string | number)[])[]): void {
  console.log(`| ${head.join(" | ")} |`);
  console.log(`|${head.map(() => "---").join("|")}|`);
  for (const r of rows) console.log(`| ${r.join(" | ")} |`);
  console.log("");
}
