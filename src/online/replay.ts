import type { Route } from "../game/ai/route";
import type { CarDef } from "../game/content/cars";
import type { LevelId } from "../game/content/rivals";
import { Match, type Setup } from "../game/match";
import type { Track } from "../game/sim/track";
import { Trial } from "../game/trial";
import { GhostWriter } from "./ghost";
import { InputReader } from "./inputs";

// Сервер повторяет заезд по нажатиям игрока. Физика и математика у всех
// одинаковые, поэтому повтор даёт то же время до последнего знака.

export interface Kit {
  track: Track;
  routes: readonly Route[];
}

/** Дольше этого соперников после финиша игрока не ждём, такты. */
const LIMIT_AFTER = 60 * 120;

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
export function replayTrial({ track, routes }: Kit, car: CarDef, inputs: Uint8Array): TrialRun | null {
  const trial = new Trial(track, car, routes);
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
  finish: number;
  best: number;
  /** На каком такте игрок финишировал. */
  ticks: number;
  /** Порядок машин, когда доехали все. */
  order: string[];
}

/** Гонка с ботами: то же зерно, та же сложность и те же нажатия дают ту же гонку. */
export function replayRace({ track, routes }: Kit, seed: number, setup: Setup, inputs: Uint8Array, level?: LevelId): RaceRun | null {
  const match = new Match(track, seed, setup, routes, { level });
  const tape = new InputReader(inputs);
  try {
    const { sim, player } = match;
    while (player.race.finish === null) {
      const commands = tape.next();
      if (!commands) return null;
      match.step(commands);
    }
    const run = { place: sim.placeOf(player), finish: player.race.finish, best: player.race.best!, ticks: sim.tick };
    // Место уже не изменится, но для кубка важно, кто за кем приехал.
    const { commands: idle } = new InputReader(new Uint8Array());
    while (sim.tick < run.ticks + LIMIT_AFTER && sim.racers.some((r) => r.race.finish === null)) match.step(idle);
    return { ...run, order: sim.order.map((r) => r.id) };
  } finally {
    match.sim.dispose();
  }
}
