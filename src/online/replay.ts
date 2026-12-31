import type { Route } from "../game/ai/route";
import type { CarDef } from "../game/content/cars";
import type { LevelId } from "../game/content/rivals";
import { Match, type Setup } from "../game/match";
import type { Track } from "../game/sim/track";
import { Trial } from "../game/trial";
import { countFeats, countShots, type Feats, noFeats, noShots, type Shots } from "../game/shots";
import { GhostWriter } from "./ghost";
import { InputReader } from "./inputs";
import { type LapLine, lapLine } from "./laps";

// Сервер повторяет заезд по нажатиям игрока. Физика и математика у всех
// одинаковые, поэтому повтор даёт то же время до последнего знака.

export interface Kit {
  track: Track;
  routes: readonly Route[];
}

export interface TrialRun {
  /** Время трёх кругов, секунды. */
  finish: number;
  best: number;
  /** Время на каждых воротах: по ним показывают отставание по ходу заезда. */
  splits: number[];
  ticks: number;
  ghost: Uint8Array;
}

/** null — по этим нажатиям машина до финиша не доехала. */
export function replayTrial({ track }: Kit, car: CarDef, inputs: Uint8Array): TrialRun | null {
  const trial = new Trial(track, car);
  const tape = new InputReader(inputs);
  const ghost = new GhostWriter();
  try {
    const { sim } = trial;
    const { race } = trial.player;
    ghost.push(trial.player.car);
    while (race.finish === null) {
      const commands = tape.next();
      if (!commands) return null;
      trial.step(commands);
      if (sim.countdown === 0 && race.time > 0) ghost.push(trial.player.car);
    }
    return { finish: race.finish, best: race.best!, splits: [...race.splits], ticks: sim.tick, ghost: ghost.encode() };
  } finally {
    trial.sim.dispose();
  }
}

export interface RaceRun {
  /** Место игрока, с 1. */
  place: number;
  /** null — игрок гонку бросил. */
  finish: number | null;
  /** Лучший круг. null — его не было или он не в счёт: доехал один и с ускорением за это. */
  best: number | null;
  /** На каком такте игрок финишировал или бросил гонку. */
  ticks: number;
  /** Порядок машин, когда доехали все, и время каждой. null — так и не доехала. */
  order: string[];
  times: (number | null)[];
  /** Круги игрока, его выстрелы и всё остальное, что он успел. */
  laps: LapLine[];
  shots: Shots;
  feats: Feats;
}

/**
 * Гонка с ботами: то же зерно, та же сложность и те же нажатия дают ту же гонку.
 * retired — игрок говорит, что бросил её последним. null — запись этого не подтверждает.
 */
export function replayRace({ track, routes }: Kit, seed: number, setup: Setup, inputs: Uint8Array, level?: LevelId, retired = false, drift = false): RaceRun | null {
  const match = new Match(track, seed, setup, routes, { level, drift });
  const tape = new InputReader(inputs);
  const [shots, feats] = [noShots(), noFeats()];
  try {
    const { sim, player } = match;
    while (player.race.finish === null) {
      const commands = tape.next();
      if (!commands) break;
      match.step(commands);
      countShots(shots, player.id, player.events, sim.events);
      countFeats(feats, player.id, player.events, sim.events);
    }
    const { finish, best } = player.race;
    // Бросить гонку можно, только когда все соперники уже доехали. Недописанная гонка не в счёт.
    if (finish === null ? !(retired && match.last) : retired) return null;
    const run = { place: sim.placeOf(player), finish, best: finish === null ? null : best, ticks: sim.tick, laps: player.race.laps.map(lapLine), shots, feats };
    // Место уже не изменится, но для кубка важно, кто за кем приехал.
    if (finish !== null) match.conclude();
    return { ...run, ...match.result };
  } finally {
    match.sim.dispose();
  }
}
