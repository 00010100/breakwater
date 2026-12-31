import { type CarId, KASHALOT, SHERSHEN } from "./cars";
import type { Level } from "./upgrades";

// Награды и цены. Одна валюта, топлива и ремонта нет. Стартовые гипотезы для тестов.

/** Кредиты за финиш: с первого по четвёртое место. */
export const REWARDS: readonly number[] = [150, 120, 100, 90];

export const PRICES = {
  /** Новое шасси. */
  car: 900,
  shotgun: 350,
  /** Второй и третий уровень детали или модуля. */
  second: 200,
  third: 450,
} as const;

/** Эти машины есть у каждого сразу, первую игрок видит при первом запуске. */
export const STARTER_CARS: readonly CarId[] = [SHERSHEN.id, KASHALOT.id];

/** Мина открывается бесплатно после стольких законченных гонок. */
export const MINE_AFTER_RACES = 2;

/** Цена следующего уровня. null — уровень последний. */
export const stepPrice = (level: Level): number | null =>
  level === 1 ? PRICES.second : level === 2 ? PRICES.third : null;
