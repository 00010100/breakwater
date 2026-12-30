import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { SHERSHEN } from "../src/game/content/cars";
import { AUTOPILOT } from "../src/game/content/rivals";
import { Match, STARTER } from "../src/game/match";
import { Meter, wallSeconds } from "../src/game/meter";
import { Simulation } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { type Kit, KITS, num, soloLaps, table } from "./bench";

// Замеры боевой гонки: npm run measure -- раздел раздел
// Без разделов считает всё подряд, это пара минут.

/** Заезды без ввода: места, время, сколько машина тёрлась о борт. */
function still(): void {
  console.log("### Без ввода: «Шершень», газ сам, руль и тормоз не трогаем\n");
  const rows = KITS.map((kit) => {
    const places: number[] = [];
    let best = Infinity;
    let rivals = Infinity;
    let finish = 0;
    let wall = 0;
    let before = 0;
    let after = 0;
    let scrapes = 0;
    const RACES = 6;
    for (let seed = 1; seed <= RACES; seed++) {
      const { sim, player, ...rest } = run(kit, seed);
      places.push(sim.placeOf(player));
      best = Math.min(best, player.race.best ?? Infinity);
      for (const r of sim.racers) if (r !== player) rivals = Math.min(rivals, r.race.best ?? Infinity);
      finish += (player.race.finish ?? sim.time) / RACES;
      wall += (wallSeconds(rest.report) / player.race.time) * (100 / RACES);
      for (const s of rest.report.scrapes) {
        before += s.before;
        after += s.after;
        scrapes += 1;
      }
      sim.dispose();
    }
    return [kit.name, places.join(""), num(finish), num(best), num(rivals), `${num(wall, 0)} %`, `${num((before / scrapes) * 3.6, 0)} → ${num((after / scrapes) * 3.6, 0)}`];
  });
  table(["Трасса", "Места в 6 гонках", "Финиш, с", "Лучший круг, с", "Лучший круг ботов, с", "У борта", "До и после контакта, км/ч"], rows);

  function run({ track, routes }: Kit, seed: number) {
    const match = new Match(track, seed, STARTER, routes);
    const { sim, player } = match;
    const meter = new Meter(sim);
    const idle = createCommands();
    while (player.race.finish === null && sim.time < 420) {
      match.step(idle);
      meter.watch([idle]);
    }
    return { sim, player, report: meter.report(player.id) };
  }
}

/** Куда уходит скорость за круг: без ввода и у автопилота. */
function losses(): void {
  console.log("### Куда уходит скорость за три круга, км/ч\n");
  const rows = KITS.flatMap((kit) =>
    (["без ввода", "автопилот"] as const).map((who) => {
      const sim = new Simulation(kit.track, [{ id: "solo", def: SHERSHEN, grid: { at: -14, offset: 0 } }]);
      const meter = new Meter(sim);
      const bot = new Bot(kit.routes, AUTOPILOT, seeded(1));
      const cmd = createCommands();
      const [car] = sim.racers;
      while (car.race.laps.length < 3 && sim.time < 420) {
        if (who === "автопилот") bot.drive(car, sim.racers, cmd);
        sim.step([cmd]);
        meter.watch([cmd]);
      }
      const { lost } = meter.cars[0];
      sim.dispose();
      return [kit.name, who, car.race.laps.map((l) => num(l.time)).join(" / "), ...[lost.wall, lost.brake, lost.corner].map((v) => num(v * 3.6, 0))];
    }),
  );
  table(["Трасса", "Кто", "Круги, с", "Борт", "Тормоз", "Поворот"], rows);
}

/** Чистый круг: чем смелее водитель, тем быстрее. Лучший из них — эталон. */
function reference(): void {
  console.log("### Чистый круг «Шершня» при разной смелости, с\n");
  const paces = [0.6, 0.75, 0.9, 1, 1.1];
  table(["Трасса", ...paces.map((p) => num(p))], KITS.map((kit) => [kit.name, ...paces.map((p) => num(soloLaps(kit, SHERSHEN, p, 1)[1]))]));
}

const SECTIONS = { still, losses, reference };
const asked = process.argv.slice(2).filter((a): a is keyof typeof SECTIONS => a in SECTIONS);
for (const name of asked.length > 0 ? asked : (Object.keys(SECTIONS) as (keyof typeof SECTIONS)[])) SECTIONS[name]();
