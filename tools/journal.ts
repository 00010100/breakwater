import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { ITEM_IDS, type ItemId } from "../src/game/content/items";
import type { BotFight, BotSkill, LevelId } from "../src/game/content/rivals";
import { Match, STARTER } from "../src/game/match";
import type { DropRow } from "../src/game/content/drops";
import type { Racer } from "../src/game/sim/racer";
import type { Simulation } from "../src/game/sim/sim";
import { createCommands, type Grab } from "../src/game/sim/types";
import type { Kit } from "./bench";

// Журнал ящиков из раздела 8 задания: место перед рядом, сколько ящиков стояло,
// что машина получила, выбросила, применила, как изменился отрыв и кем финишировала.

/** Игрок средней руки в гонках-замерах. */
export const PILOT: BotSkill = { pace: 0.72, line: 0.7, reaction: 0.2, mistakes: 0.5, longWay: 0 };
export const PILOT_FIGHT: BotFight = { front: "rocket", trap: "oil", aim: 0.25, straightOnly: false, reserve: 0, tail: 0.6, recharge: 0, notice: 0.9 };

/** Догнал — это не дальше стольких секунд от соперника не позже чем через столько секунд после подбора. */
const CATCH_SECONDS = 2;
const CHASE_SECONDS = 10;

/** Проезд машины через ряд. */
export interface Pass {
  row: string;
  /** Место за 30 м до ряда. */
  place: number;
  /** Сколько ящиков стояло, когда машина подъехала. */
  free: number;
  /** Слот был занят: взять нечего. */
  full: boolean;
  got: ItemId | null;
}
/** Применённый предмет: отставание от машины впереди перед ним и через 5 с, секунды. */
export interface Use {
  item: ItemId;
  place: number;
  before: number | null;
  after: number | null;
}
/** Погоня после подбора: отставание в этот миг и вернулась ли машина в две секунды от соперника. */
export interface Chase {
  item: ItemId;
  place: number;
  gap: number;
  caught: boolean;
}
export interface Season {
  chases: Chase[];
  /** Что выпало по таблице, что досталось и как взят ящик. */
  drops: { chances: DropRow; rolled: ItemId; item: ItemId; how: Grab }[];
  races: number;
  passes: Pass[];
  uses: Use[];
  dumped: number;
  swapped: number;
  /** Место каждой машины на финише и «Шаленство», которое она получила. */
  finishes: { id: string; place: number; frenzied: boolean; picked: number; laps: number[]; gap: number }[];
  /** В скольких гонках машина, которая шла последней после первого круга, выиграла. */
  comebacks: number;
  /** Гонки, где последнему хоть раз выпало «Шаленство», когда он шёл последним. */
  lastFrenzy: number;
  /** Гонки, где у победителя было «Шаленство». */
  frenzyWins: number;
  /** Смен лидера за гонку. */
  leads: number;
  /** Секунды гонки игрока, когда до ближайшего соперника больше шести секунд. */
  alone: number;
  seconds: number;
}

/** Отставание по времени от машины впереди: метры делятся на свою скорость. */
function behind(sim: Simulation, racer: Racer): number | null {
  const place = sim.order.indexOf(racer);
  if (place === 0) return null;
  const ahead = sim.order[place - 1];
  if (ahead.race.finish !== null) return null;
  return (ahead.distance - racer.distance) / Math.max(12, Math.hypot(racer.car.vx, racer.car.vy));
}

/** Сыграть races гонок с зёрнами от 1: одни и те же условия для любой версии правил. */
export function season(kit: Kit, level: LevelId, races: number, pilotSkill: BotSkill = PILOT): Season {
  const out: Season = { races, chases: [], drops: [], passes: [], uses: [], dumped: 0, swapped: 0, finishes: [], comebacks: 0, lastFrenzy: 0, frenzyWins: 0, leads: 0, alone: 0, seconds: 0 };
  const { main } = kit.track;
  for (let seed = 1; seed <= races; seed++) {
    const match = new Match(kit.track, seed, STARTER, kit.routes, { level });
    const { sim, player } = match;
    const pilot = new Bot(kit.routes, pilotSkill, seeded(seed + 900), PILOT_FIGHT);
    const cmd = createCommands();
    const near = new Map<string, Pass>();
    const waiting: { at: number; racer: Racer; use: Use }[] = [];
    const chasing: { until: number; racer: Racer; chase: Chase }[] = [];
    let leader = "";
    let last: Racer | null = null;
    let treat = false;
    while (sim.time < 260 && sim.racers.some((r) => r.race.finish === null)) {
      if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.field);
      match.step(cmd);
      if (sim.order[0].id !== leader && sim.countdown === 0) {
        if (leader !== "") out.leads += 1;
        leader = sim.order[0].id;
      }
      if (last === null && sim.racers.every((r) => r.race.laps.length > 0)) last = sim.order[sim.racers.length - 1];
      if (player.race.finish === null && player.race.lap > 0) {
        out.seconds += 1 / 60;
        const gap = Math.min(...sim.racers.filter((r) => r !== player).map((r) => Math.abs(r.distance - player.distance)));
        if (gap / Math.max(12, Math.hypot(player.car.vx, player.car.vy)) > 6) out.alone += 1 / 60;
      }
      for (const r of sim.racers) {
        if (r.race.lap > 0 && r.race.finish === null) {
          for (const row of sim.crates.rows) {
            const key = `${r.id} ${row.id} ${r.race.lap}`;
            const to = main.wrap(row.at - r.location.progress);
            if (to < 30 && !near.has(key)) {
              const pass: Pass = { row: row.id, place: sim.placeOf(r), free: 0, full: false, got: null };
              near.set(key, pass);
              out.passes.push(pass);
            }
            const pass = near.get(key);
            // В последний миг перед рядом: что ещё стоит и свободен ли слот.
            if (pass && pass.got === null && to > 4 && to < 9) {
              pass.free = row.crates.filter((c) => c.wait === 0).length;
              pass.full = r.fighter.item !== null;
            }
          }
        }
        for (const e of r.events) {
          if (e.type === "pickup") {
            const pass = near.get(`${r.id} ${e.row} ${r.race.lap}`);
            if (pass) pass.got = e.item;
            out.drops.push({ chances: e.chances, rolled: e.rolled, item: e.item, how: e.how });
            const gap = behind(sim, r);
            if (gap !== null && gap > CATCH_SECONDS) {
              const chase: Chase = { item: e.item, place: sim.placeOf(r), gap, caught: false };
              out.chases.push(chase);
              chasing.push({ until: sim.time + CHASE_SECONDS, racer: r, chase });
            }
            if (e.item === "frenzy" && e.place === sim.racers.length) treat = true;
          }
          if (e.type === "dumped") out.dumped += 1;
          if (e.type === "swapped") out.swapped += 1;
        }
      }
      for (const e of sim.events) {
        if (e.type !== "use") continue;
        const racer = sim.racers.find((r) => r.id === e.by)!;
        const use: Use = { item: e.item, place: sim.placeOf(racer), before: behind(sim, racer), after: null };
        out.uses.push(use);
        waiting.push({ at: sim.time + 5, racer, use });
      }
      for (const { until, racer, chase } of chasing) {
        if (chase.caught || sim.time > until || racer.race.finish !== null) continue;
        const gap = behind(sim, racer);
        chase.caught = sim.placeOf(racer) < chase.place || (gap !== null && gap <= CATCH_SECONDS);
      }
      while (waiting.length > 0 && waiting[0].at <= sim.time) {
        const { racer, use } = waiting.shift()!;
        // Обогнал — отставания больше нет.
        if (racer.race.finish === null) use.after = sim.placeOf(racer) < use.place ? 0 : behind(sim, racer);
      }
    }
    const best = sim.order[0].race.finish ?? 0;
    sim.order.forEach((r, i) => {
      const picked = r.race.laps.length;
      out.finishes.push({ id: r.id, place: i + 1, frenzied: r.race.frenzied, picked, laps: r.race.laps.map((l) => l.time), gap: (r.race.finish ?? 260) - best });
    });
    if (last === sim.order[0]) out.comebacks += 1;
    if (treat) out.lastFrenzy += 1;
    if (sim.order[0].race.frenzied) out.frenzyWins += 1;
    sim.dispose();
  }
  return out;
}

export const countItems = (list: readonly (ItemId | null)[]): Record<ItemId, number> =>
  Object.fromEntries(ITEM_IDS.map((id) => [id, list.filter((q) => q === id).length])) as Record<ItemId, number>;

/** Гонка с одной ошибкой: на первом круге игрок stop секунд стоит на тормозе. */
export function afterStop(kit: Kit, level: LevelId, seed: number, stop: number): { lap1: number; end: number; place: number; lost: boolean } {
  const match = new Match(kit.track, seed, STARTER, kit.routes, { level });
  const { sim, player } = match;
  const pilot = new Bot(kit.routes, PILOT, seeded(seed + 900), PILOT_FIGHT);
  const cmd = createCommands();
  /** Секунды до ближайшего соперника впереди: сколько он прошёл эту точку раньше. */
  const gap = () => {
    const ahead = sim.racers.filter((r) => r !== player && r.distance > player.distance && r.race.finish === null);
    if (ahead.length === 0) return 0;
    return Math.min(...ahead.map((r) => r.distance - player.distance)) / Math.max(15, match.sim.track.main.length / 34);
  };
  let left = stop;
  let lap1: number | null = null;
  let end = 0;
  while (sim.time < 260 && player.race.finish === null) {
    if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.field);
    if (left > 0 && player.race.lap === 1 && player.location.progress > 240 && player.location.progress < 400) {
      Object.assign(cmd, createCommands(), { brake: true });
      left -= 1 / 60;
    }
    match.step(cmd);
    if (player.race.lap === 2 && lap1 === null) lap1 = gap();
    if (sim.racers.some((r) => r !== player && r.race.finish === null)) end = gap();
  }
  const place = sim.placeOf(player);
  const rivals = sim.racers.filter((r) => r !== player && r.race.finish !== null).map((r) => player.race.finish! - r.race.finish!);
  // Последний и дальше трёх секунд от третьего: группа потеряна.
  const lost = place === sim.racers.length && Math.min(...rivals) > 3;
  if (place > 1) end = Math.min(...rivals.filter((d) => d > 0));
  sim.dispose();
  return { lap1: lap1 ?? 0, end, place, lost };
}
