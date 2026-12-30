import file from "./drops.json";
import type { ItemId } from "./items";

// Что выпадает из общих ящиков. Числа лежат в drops.json: это файл игрового
// задания, его можно править, не трогая код.

/** Как предметы названы в файле. */
const NAMES = {
  shield: "shield",
  repair: "repair",
  pulse: "impulse",
  emp: "emp",
  nitro: "nitro",
  interceptor: "interceptor",
  frenzy: "frenzy",
} as const satisfies Record<string, ItemId>;
type FileName = keyof typeof NAMES;
const NAMED = Object.keys(NAMES) as FileName[];

/** Шансы в процентах для каждого места, с первого. */
export const CHANCES: readonly Readonly<Record<ItemId, number>>[] = Object.values(file.weightsPercentByPosition).map(
  (row) => Object.fromEntries(NAMED.map((name) => [NAMES[name], row[name]])) as Record<ItemId, number>,
);

/** Что получает тот, кому выпавшее сейчас не пригодится или не положено. */
export const INSTEAD = {
  /** Ремкомплект при целой броне. */
  repair: NAMES[file.fullArmorRepairReplacement as FileName],
  /** «Шаленство» во второй раз за гонку. */
  again: NAMES[file.frenzy.duplicateReplacement as FileName],
  /** «Шаленство» у того, кто вышел в лидеры, не успев его включить. */
  leader: NAMES[file.frenzy.leaderBeforeActivationReplacement as FileName],
} as const;

/** Ящик появляется снова через столько секунд гонки. */
export const RESPAWN_SECONDS = file.respawnSeconds;

/** Кто открывает ящик. */
export interface Opener {
  /** Место в момент касания, с 1. */
  place: number;
  /** Чинить нечего: броня цела или машина и так в ремонте после пробоя. */
  whole: boolean;
  /** Своё «Шаленство» в этой гонке уже получила. */
  frenzied: boolean;
}

/** Что лежит в ящике для этой машины. chance — жребий ящика, от 0 до 1. */
export function dropFor({ place, whole, frenzied }: Opener, chance: number): ItemId {
  const row = CHANCES[Math.min(Math.max(place, 1), CHANCES.length) - 1];
  let left = chance * 100;
  let item: ItemId = "nitro";
  for (const name of NAMED) {
    const id = NAMES[name];
    if (row[id] === 0) continue;
    item = id;
    left -= row[id];
    if (left < 0) break;
  }
  if (item === "repair" && whole) return INSTEAD.repair;
  if (item === "frenzy" && (place <= 1 || frenzied)) return INSTEAD.again;
  return item;
}
