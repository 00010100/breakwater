// Снимок симуляции для сетевой гонки. Каждое поле названо один раз: при записи
// num(x) кладёт x в снимок и возвращает его же, при чтении возвращает число из
// снимка. Поэтому запись и чтение не могут разойтись.

export interface StateIO {
  /** Снимок читают, а не пишут. */
  readonly reading: boolean;
  /** Дробное число, четыре байта. */
  num(v: number): number;
  /** Целое от 0 до 65535. */
  int(v: number): number;
  flag(v: boolean): boolean;
}

/** Число, которого может не быть. */
export const maybe = (io: StateIO, v: number | null): number | null => (io.flag(v !== null) ? io.num(v ?? 0) : null);

/** Список. При чтении one получает undefined и собирает элемент из снимка. */
export function list<T>(io: StateIO, items: readonly T[], one: (item?: T) => T): T[] {
  const n = io.int(items.length);
  return Array.from({ length: n }, (_, i) => one(io.reading ? undefined : items[i]));
}
