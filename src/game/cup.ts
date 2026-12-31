import type { CarId } from "./content/cars";
import type { LevelId } from "./content/rivals";
import balance from "./content/balance.json";
import { type CupId, cupDef } from "./content/cups";
import type { TrackId } from "./content/tracks";

/** Очки за место в гонке. */
export const CUP_POINTS: readonly number[] = balance.cup.pointsByPlace;
/**
 * Правила серии. С версии 4 гонка, которую игрок закончил раньше финиша,
 * засчитывается: последнее место, DNF и его очки. До неё такую гонку можно было
 * переиграть, и серии, начатые тогда, доигрываются так же.
 */
export const CUP_RULES = 4;
const RETIRE_COUNTS = 4;

/** Одна пройденная гонка кубка. */
export interface CupStage {
  track: TrackId;
  /** Команды по местам. */
  order: string[];
  /** Время каждой в том же порядке, секунды. null — не доехала. Пустой список — времена не сохранились. */
  times: (number | null)[];
  /** На чём ехал игрок. null — не сохранилось. */
  car: CarId | null;
}

/** Начатый кубок. */
export interface CupState {
  id: string;
  /** Какой это кубок. */
  cup: CupId;
  rules: number;
  /** Сложность соперников: одна на все три гонки. */
  level: LevelId;
  /** Когда начат, мс. 0 — неизвестно. */
  started: number;
  /** Названия команд на момент старта. */
  names: Record<string, string>;
  stages: CupStage[];
}

/** Приз за кубок: granted — открылся сейчас, owned — уже был. null — не победа. */
export type CupPrize = "granted" | "owned" | null;

/** Законченный кубок. Больше не меняется, кроме отметки о просмотре. */
export interface CupRecord extends CupState {
  ended: number;
  /** Итоговый порядок и очки в том же порядке. */
  order: string[];
  points: number[];
  prize: CupPrize;
  /** Игрок уже видел итоги. */
  seen: boolean;
  /** Собран из записи, сделанной до истории: ни времён, ни машин, ни даты в ней нет. */
  restored: boolean;
}

export interface CupRow {
  id: string;
  /** Место в каждой прошедшей гонке. */
  places: number[];
  points: number;
}

/** Засчитает ли серия гонку, которую игрок бросил после финиша всех соперников. */
export const retireCounts = (cup: Pick<CupState, "rules"> | null): boolean => (cup?.rules ?? CUP_RULES) >= RETIRE_COUNTS;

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

/** Таблица серии, начатой или законченной. */
export const rowsOf = ({ stages }: Pick<CupState, "stages">, teams: readonly string[]): CupRow[] =>
  cupTable(stages.map((s) => s.order), teams);

/** Время команды на этапе. undefined — не сохранилось, null — не доехала. */
export const timeOf = ({ order, times }: CupStage, id: string): number | null | undefined => times[order.indexOf(id)];

/** Почему при равных очках одна команда выше другой. */
export interface Tie {
  points: number;
  above: string;
  below: string;
  /** Их места на последнем этапе. */
  places: readonly [number, number];
}

/** Ничья, которая решила место команды id: с соседом сверху, а если его нет, то снизу. */
export function tieOf(rows: readonly CupRow[], id: string): Tie | null {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0 || rows[at].places.length === 0) return null;
  const same = (i: number) => rows[i]?.points === rows[at].points;
  const pair = same(at - 1) ? [at - 1, at] : same(at + 1) ? [at, at + 1] : null;
  if (!pair) return null;
  const [above, below] = pair.map((i) => rows[i]);
  return { points: above.points, above: above.id, below: below.id, places: [above.places.at(-1)!, below.places.at(-1)!] };
}

/** Место команды в законченном кубке, с 1. */
export const placeIn = ({ order }: Pick<CupRecord, "order">, id: string): number => order.indexOf(id) + 1;
export const pointsIn = ({ order, points }: Pick<CupRecord, "order" | "points">, id: string): number => points[order.indexOf(id)];

/** Сумма времени трёх законченных гонок. Не доехал хоть раз — Infinity: DNF быстрым временем не бывает. */
export function totalTime({ stages, cup }: Pick<CupState, "stages" | "cup">, id: string): number {
  let sum = 0;
  for (const stage of stages) sum += timeOf(stage, id) ?? Infinity;
  return stages.length === cupDef(cup).tracks.length ? sum : Infinity;
}

/** Лучший результат команды id в этом кубке среди одной сложности и одних правил: место, потом очки, потом время. */
export function bestCup(records: readonly CupRecord[], id: string, level: LevelId, cup: CupId, rules = CUP_RULES): CupRecord | null {
  let best: CupRecord | null = null;
  for (const r of records) {
    if (r.cup !== cup || r.level !== level || r.rules !== rules) continue;
    if (!best || compare(r, best, id) < 0) best = r;
  }
  return best;
}

function compare(a: CupRecord, b: CupRecord, id: string): number {
  const place = placeIn(a, id) - placeIn(b, id);
  const points = pointsIn(b, id) - pointsIn(a, id);
  if (place !== 0 || points !== 0) return place || points;
  const [ta, tb] = [totalTime(a, id), totalTime(b, id)];
  return ta === tb ? 0 : ta - tb;
}

/** Машина на все гонки кубка. null — разные или не сохранились. */
export function carOfCup({ stages }: Pick<CupState, "stages">): CarId | null {
  const [first] = stages;
  return first && stages.every((s) => s.car === first.car) ? first.car : null;
}
