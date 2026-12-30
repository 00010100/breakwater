// Предметы третьего слота: лежат на трассе, действуют один раз и заряда не
// просят. Метры, секунды. Стартовые гипотезы для тестов.

export const ITEMS = {
  /** Тяга ×1,4. Воздух держит как обычно, поэтому предел скорости сам растёт на 18 %. */
  nitro: { thrust: 1.4, seconds: 2 },
  /** Гасит одно чужое попадание, пятно или толчок. */
  shield: { seconds: 3 },
} as const;

export type ItemId = keyof typeof ITEMS;
export const ITEM_IDS = Object.keys(ITEMS) as ItemId[];

/** Ближе этого к середине машины предмет подбирается, метры. */
export const PICKUP_REACH = 2.5;
