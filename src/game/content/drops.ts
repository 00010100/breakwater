import balance from "./balance.json";
import type { ItemId } from "./items";

// Что выпадает из общих ящиков. Числа лежат в balance.json: это файл игрового
// задания, его можно править, не трогая код.

const { crates } = balance;

/** Как предметы названы в файле. */
const NAMES = {
  nitro: "nitro",
  frenzy: "frenzy",
  interceptor: "interceptor",
  shield: "shield",
  repair: "repair",
  pulse: "impulse",
  emp: "emp",
} as const satisfies Record<string, ItemId>;
type FileName = keyof typeof NAMES;
const NAMED = Object.keys(NAMES) as FileName[];

/** Строка таблицы: место, а у четвёртого ещё и отставание. solo — на трассе больше никого. */
export type DropRow = keyof typeof crates.baseWeightsPercent;
export const DROP_ROWS = Object.keys(crates.baseWeightsPercent) as DropRow[];

/** Шансы в процентах. */
export const CHANCES = Object.fromEntries(
  DROP_ROWS.map((row) => [row, Object.fromEntries(NAMED.map((name) => [NAMES[name], crates.baseWeightsPercent[row][name]]))]),
) as Readonly<Record<DropRow, Readonly<Record<ItemId, number>>>>;

/** До стольких секунд включительно отставание четвёртого малое и среднее. Дальше второго числа — большое. */
export const [CLOSE_SECONDS, FAR_SECONDS] = crates.fourthPlaceGapUpperBoundsSeconds;
/** Столько подборов подряд без ускорения терпит далеко отставший, следующий его гарантирует. */
export const DRY_LIMIT = crates.fourthFarMaxConsecutiveNonBoosts;
/** Ящик появляется снова через столько секунд гонки. */
export const RESPAWN_SECONDS = crates.respawnSeconds;

export const isBoost = (item: ItemId): boolean => item === "nitro" || item === "frenzy";

/** Кто открывает ящик и что вокруг него. */
export interface Opener {
  /** Место в момент касания, с 1. Финишировавшие впереди. */
  place: number;
  /**
   * Отставание от ближайшего соперника впереди, который ещё едет, и отрыв от
   * ближайшего сзади, секунды. null — там никого нет.
   */
  ahead: number | null;
  behind: number | null;
  /** Остался на трассе один. */
  alone: boolean;
  /** Чинить нечего: броня цела или машина и так в ремонте после пробоя. */
  whole: boolean;
  /** Своё «Шаленство» в этой гонке уже получила. */
  frenzied: boolean;
  /** Есть соперник, на которого ЭМИ сейчас подействует. */
  jammable: boolean;
  /** Подборов подряд без ускорения, пока машина далеко позади. */
  dry: number;
}

/** Почему вместо выпавшего достался другой предмет. */
export type Swap = "leader" | "again" | "whole" | "no-target" | "isolated" | "guarded" | "mercy";

export interface Drop {
  row: DropRow;
  /** Что выпало по таблице. */
  rolled: ItemId;
  item: ItemId;
  /** null — осталось выпавшее. */
  why: Swap | null;
}

const distant = (seconds: number | null): boolean => seconds === null || seconds > FAR_SECONDS;

export function rowFor({ place, ahead, alone }: Pick<Opener, "place" | "ahead" | "alone">): DropRow {
  if (alone) return "solo";
  if (place <= 1) return "first";
  if (place === 2) return "second";
  if (place === 3) return "third";
  // Отставания ещё нет: старт только что был.
  const gap = ahead ?? 0;
  return gap <= CLOSE_SECONDS ? "fourthClose" : gap <= FAR_SECONDS ? "fourthMid" : "fourthFar";
}

function roll(row: Readonly<Record<ItemId, number>>, chance: number): ItemId {
  let left = chance * 100;
  let item: ItemId = "nitro";
  for (const name of NAMED) {
    const id = NAMES[name];
    if (row[id] === 0) continue;
    item = id;
    left -= row[id];
    if (left < 0) break;
  }
  return item;
}

/** Выпавшее, которое сейчас ни к чему или не положено, меняется на полезное. */
function instead(item: ItemId, opener: Opener): [ItemId, Swap] | null {
  const { place, ahead, behind, whole, frenzied, jammable } = opener;
  switch (item) {
    case "frenzy":
      return place <= 1 ? ["nitro", "leader"] : frenzied ? ["nitro", "again"] : null;
    case "repair":
      return whole ? ["shield", "whole"] : null;
    case "interceptor":
      return ahead === null ? ["nitro", "no-target"] : null;
    case "impulse":
      return distant(ahead) && distant(behind) ? ["nitro", "isolated"] : null;
    case "emp":
      return jammable ? null : ["nitro", "guarded"];
    default:
      return null;
  }
}

/** Что лежит в ящике для этой машины. chance — жребий ящика, от 0 до 1. */
export function dropFor(opener: Opener, chance: number): Drop {
  const row = rowFor(opener);
  const weights = CHANCES[row];
  const rolled = roll(weights, chance);
  if (row === "fourthFar" && opener.dry >= DRY_LIMIT && !isBoost(rolled)) return { row, rolled, item: "nitro", why: "mercy" };
  const [item, why] = instead(rolled, opener) ?? [rolled, null];
  return { row, rolled, item, why };
}
