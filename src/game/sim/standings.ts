import type { RaceState } from "./types";

/** Что нужно знать о машине, чтобы определить её место. */
export interface Placed {
  /** Метры от линии старта. */
  distance: number;
  race: Pick<RaceState, "finish" | "splits">;
}

/**
 * Места: сначала финишировавшие по времени, за ними остальные по пройденному
 * пути. Место после финиша уже не меняется.
 */
export const standings = <T extends Placed>(racers: readonly T[]): T[] =>
  [...racers].sort((a, b) => {
    const fa = a.race.finish;
    const fb = b.race.finish;
    if (fa !== null && fb !== null) return fa - fb;
    if (fa !== null) return -1;
    if (fb !== null) return 1;
    return b.distance - a.distance;
  });

/**
 * На сколько секунд behind отстаёт от ahead в этот миг. Считается по воротам,
 * которые прошли обе, и растёт само, пока догоняющий едет к воротам, которые
 * передний уже прошёл. Отстал на круг — Infinity. null — общих ворот ещё не было.
 */
export function gapNow(ahead: Placed, behind: Placed, now: number, lap: number): number | null {
  if (ahead.distance - behind.distance >= lap) return Infinity;
  const passed = gapSeconds(ahead, behind);
  const next = ahead.race.splits[behind.race.splits.length];
  const waiting = next === undefined ? null : now - next;
  if (passed === null && waiting === null) return null;
  return Math.round(Math.max(0, passed ?? 0, waiting ?? 0) * 100) / 100;
}

/** Отставание по времени на последних воротах, которые прошли обе машины. */
export function gapSeconds(ahead: Placed, behind: Placed): number | null {
  const i = Math.min(ahead.race.splits.length, behind.race.splits.length) - 1;
  return i < 0 ? null : behind.race.splits[i] - ahead.race.splits[i];
}
