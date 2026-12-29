import { TRACKS } from "./content/tracks";

/** Кубок: три гонки подряд, по одной на каждой трассе. */
export const CUP_TRACKS: readonly string[] = TRACKS.map((t) => t.id);
/** Очки за место в гонке. */
export const CUP_POINTS: readonly number[] = [6, 4, 2, 1];

export interface CupRow {
  id: string;
  /** Место в каждой прошедшей гонке. */
  places: number[];
  points: number;
}

/**
 * Таблица кубка. results — порядок машин на финише каждой гонки. При равных
 * очках выше тот, кто лучше приехал в последней гонке.
 */
export function cupTable(results: readonly (readonly string[])[], teams: readonly string[]): CupRow[] {
  const last = results[results.length - 1] ?? teams;
  return teams
    .map((id) => {
      const places = results.map((order) => order.indexOf(id) + 1);
      return { id, places, points: places.reduce((sum, p) => sum + CUP_POINTS[p - 1], 0) };
    })
    .sort((a, b) => b.points - a.points || last.indexOf(a.id) - last.indexOf(b.id));
}
