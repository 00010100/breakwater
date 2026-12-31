import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { CARS } from "../src/game/content/cars";
import { botOf, type LevelId, LEVELS, RIVALS } from "../src/game/content/rivals";
import { loadoutOf } from "../src/game/content/upgrades";
import { Match } from "../src/game/match";
import { MAIN } from "../src/game/sim/track";
import { createCommands } from "../src/game/sim/types";
import { type Kit, KITS, num, table } from "./bench";

// Автоматические старты: четыре бота едут настоящую гонку, за игрока тоже бот.
// Собираем то, что ломает трассу: где застревают, не теряются ли ворота, как
// часто едут короткой дорогой и чем кончаются прыжки.
// npm run starts [-- трассы через запятую [стартов на уровень [первый номер]]]

/** Дольше гонка не длится: кто не доехал, тот застрял, секунды. */
const LIMIT = 260;
/** Через столько тактов после прыжка смотрим, едет ли машина дальше. */
const SETTLED = 40;

interface Tally {
  races: number;
  dnf: number;
  winner: number;
  spread: number;
  laps: number;
  shortcuts: number;
  leaps: number;
  clean: number;
  returns: Map<string, number>;
  /** Круг засчитан, а ворота на нём пройдены не все или не по порядку. */
  gateErrors: number;
  touches: number;
}

function start(kit: Kit, level: LevelId, seed: number, tally: Tally): void {
  const rival = RIVALS[seed % RIVALS.length];
  const loadout = loadoutOf(seed % 3 ? "rocket" : "shotgun", seed % 2 ? "oil" : "mine");
  const match = new Match(kit.track, seed, { car: CARS[seed % CARS.length], loadout }, kit.routes, { level, drift: seed % 2 === 0, slot: seed % 4 });
  const { sim, player } = match;
  const { skill, fight } = botOf(rival, level, kit.id);
  const bot = new Bot(kit.routes, skill, seeded(seed + 900), { ...fight, front: loadout.front.kind, trap: loadout.rear.kind });
  const cmd = createCommands();
  const gates = kit.track.gates.length;
  const middle = new Map(kit.track.branches.map((b) => [b.id, b.path.length / 2]));
  const watch = sim.racers.map((r) => ({ forked: false, landed: -1, gate: r.race.nextGate }));
  while (sim.racers.some((r) => r.race.finish === null) && sim.time < LIMIT) {
    if (sim.countdown === 0) bot.drive(player, sim.racers, cmd, sim.field);
    match.step(cmd);
    sim.racers.forEach((r, i) => {
      const w = watch[i];
      const { path, s } = r.location;
      // У самой развилки машина может числиться на обеих дорогах: веткой считаем её середину.
      if (!w.forked && s > (middle.get(path) ?? Infinity)) {
        w.forked = true;
        tally.shortcuts += 1;
      }
      // Следующие ворота меняются только на соседние.
      if (r.race.nextGate !== w.gate && r.race.finish === null) {
        if (r.race.nextGate !== (w.gate + 1) % gates) tally.gateErrors += 1;
        w.gate = r.race.nextGate;
      }
      for (const e of r.events) {
        if (e.type === "leap") tally.leaps += 1;
        if (e.type === "land") w.landed = sim.tick;
        if (e.type === "touch") tally.touches += 1;
        if (e.type === "lap") {
          tally.laps += 1;
          w.forked = false;
        }
        if (e.type === "return") {
          const where = `${path === MAIN ? "" : `${path} `}${Math.round(s / 20) * 20}`;
          tally.returns.set(where, (tally.returns.get(where) ?? 0) + 1);
          if (w.landed >= 0) w.landed = -1;
        }
      }
      if (w.landed >= 0 && sim.tick - w.landed >= SETTLED) {
        w.landed = -1;
        if (Math.hypot(r.car.vx, r.car.vy) > 10) tally.clean += 1;
      }
    });
  }
  const times = sim.racers.map((r) => r.race.finish).filter((t) => t !== null);
  tally.races += 1;
  tally.dnf += sim.racers.length - times.length;
  tally.winner += Math.min(...times);
  tally.spread += Math.max(...times) - Math.min(...times);
  sim.dispose();
}

const [only = "", count = "20", from = "1"] = process.argv.slice(2);
const kits = KITS.filter((k) => !only || only.split(",").includes(k.id));
const rows = kits.flatMap((kit) =>
  LEVELS.map(({ id, name }) => {
    const tally: Tally = { races: 0, dnf: 0, winner: 0, spread: 0, laps: 0, shortcuts: 0, leaps: 0, clean: 0, returns: new Map(), gateErrors: 0, touches: 0 };
    for (let i = 0; i < Number(count); i++) start(kit, id, Number(from) + i, tally);
    const { races, laps, leaps } = tally;
    const stuck = [...tally.returns].sort((a, b) => b[1] - a[1]).map(([where, n]) => `${where} м${n > 1 ? ` ×${n}` : ""}`);
    return [
      kit.name,
      name,
      races,
      tally.dnf,
      num(tally.winner / races, 1),
      num(tally.spread / races, 1),
      stuck.length > 0 ? stuck.join(", ") : "нет",
      tally.gateErrors,
      `${Math.round((100 * tally.shortcuts) / laps)} %`,
      leaps > 0 ? `${leaps}, удачных ${tally.clean}` : "нет",
      num(tally.touches / laps, 1),
    ];
  }),
);
table(["Трасса", "Уровень", "Стартов", "Не доехали", "Победитель, с", "Разрыв, с", "Возвраты на трассу", "Ошибки ворот", "Кругов через ветку", "Прыжки", "Касаний борта за круг"], rows);
