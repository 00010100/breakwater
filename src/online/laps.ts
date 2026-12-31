import type { LapRecord } from "../game/sim/types";

// Время показываем и храним целыми миллисекундами. Округляем один раз, здесь:
// поэтому HUD, итоги, история и сервер не расходятся на сотую.

export const toMs = (seconds: number): number => Math.round(seconds * 1000);

/** Почему круг не идёт в зачёт. */
export type Void = "alone";

/** Один круг в подробностях заезда. */
export interface LapLine {
  /** Целые миллисекунды. */
  time: number;
  /** null — круг в зачёте. */
  void: Void | null;
  returns: number;
}

export const lapLine = ({ time, eased, returns }: LapRecord): LapLine => ({ time: toMs(time), void: eased ? "alone" : null, returns });

const least = (laps: readonly LapLine[]): number | null => laps.reduce<number | null>((best, { time }) => (best === null || time < best ? time : best), null);
/** Самый быстрый круг заезда, какой бы он ни был. */
export const fastest = (laps: readonly LapLine[]): number | null => least(laps);
/** Лучший круг, который идёт в рекорд. */
export const counted = (laps: readonly LapLine[]): number | null => least(laps.filter((l) => l.void === null));
