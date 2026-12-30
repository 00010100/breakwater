/** Характеристики машины. Метры, секунды, радианы. Стартовые гипотезы для тестов. */
export interface CarDef {
  id: string;
  name: string;
  length: number;
  width: number;
  mass: number;
  /** Максимальная скорость, м/с. */
  maxSpeed: number;
  /** Ускорение с места, м/с². Падает до нуля к максимальной скорости. */
  engineAccel: number;
  brakeDecel: number;
  wheelBase: number;
  /** Предел угла колёс на малой скорости. */
  maxSteer: number;
  /** Скорость поворота руля: доля полного хода в секунду, от центра и к центру. */
  steerIn: number;
  steerOut: number;
  /** Боковое сцепление, м/с²: пока держится и когда уже скользит. */
  grip: number;
  slideGrip: number;
  /** Боковая скорость, при которой сцепление начинает падать и упало совсем, м/с. */
  slideFrom: number;
  slideFull: number;
  /** Насколько руль просит больше, чем даёт сцепление: обычно и с тормозом. */
  turnIn: number;
  brakeTurnIn: number;
  /** Какая доля бокового ускорения уходит в потерю скорости. */
  cornerDrag: number;
  /** Как быстро кузов набирает угловую скорость, рад/с². */
  yawAccel: number;
  armour: number;
  /** Что остаётся на грунтовой обочине: доля максимальной скорости и бокового сцепления. */
  dirt: { speed: number; grip: number };
}

/** Борт. Правила одни для человека и ботов. Стартовые гипотезы для тестов. */
export const WALL = {
  /** Касание короче этого стоит только искр, секунды. */
  freeSeconds: 0.25,
  /** Разрыв короче этого не прерывает серию: машина прошла стык секций. */
  gapSeconds: 0.1,
  /** Доля тяги, пока машина трётся о борт. */
  thrust: 0.4,
  /** Трение: скорость тает как e^(−friction · t), 1/с. */
  friction: 0.65,
} as const;

/** Хэтчбек «Шершень»: 112 км/ч, 0–80 км/ч за 3,2 с. */
export const SHERSHEN: CarDef = {
  id: "shershen",
  name: "Шершень",
  length: 4.2,
  width: 1.9,
  mass: 1100,
  maxSpeed: 112 / 3.6,
  engineAccel: 8.7,
  brakeDecel: 18,
  wheelBase: 2.6,
  maxSteer: 0.6,
  steerIn: 7.5,
  steerOut: 12,
  grip: 13.5,
  slideGrip: 11,
  slideFrom: 1.5,
  slideFull: 6,
  turnIn: 1.2,
  brakeTurnIn: 1.5,
  cornerDrag: 0.3,
  yawAccel: 16,
  armour: 100,
  dirt: { speed: 0.68, grip: 0.82 },
};

/** Низкое купе «Скат»: 124 км/ч, 0–80 км/ч за 4,0 с. Лёгкое, в контакте отлетает дальше. */
export const SKAT: CarDef = {
  ...SHERSHEN,
  id: "skat",
  name: "Скат",
  length: 4.3,
  mass: 900,
  maxSpeed: 124 / 3.6,
  engineAccel: 6.6,
  grip: 13.7,
  cornerDrag: 0.25,
  armour: 80,
  dirt: { speed: 0.6, grip: 0.74 },
};

/** Пикап «Буксир»: 105 км/ч, 0–80 км/ч за 3,7 с. Тяжёлый, по обочине едет почти как по дороге. */
export const BUKSYR: CarDef = {
  ...SHERSHEN,
  id: "buksyr",
  name: "Буксир",
  length: 4.5,
  width: 2,
  mass: 1600,
  maxSpeed: 105 / 3.6,
  engineAccel: 7.9,
  wheelBase: 2.8,
  grip: 15,
  slideGrip: 12.5,
  cornerDrag: 0.28,
  armour: 130,
  dirt: { speed: 0.86, grip: 0.93 },
};

/**
 * Большой внедорожник «Кашалот»: 114 км/ч, 0–80 км/ч за 3,0 с. Полный привод рвёт с места
 * быстрее всех и хорошо держит грунт. Плата за две тонны: тормозит дольше,
 * в поворот входит нехотя и скользит раньше, а попасть в такой борт проще.
 */
export const KASHALOT: CarDef = {
  ...SHERSHEN,
  id: "kashalot",
  name: "Кашалот",
  length: 4.9,
  width: 2.1,
  mass: 2100,
  maxSpeed: 114 / 3.6,
  engineAccel: 9.2,
  brakeDecel: 13.5,
  wheelBase: 3,
  steerIn: 6,
  steerOut: 10,
  grip: 13,
  slideGrip: 10.8,
  turnIn: 1.15,
  brakeTurnIn: 1.4,
  cornerDrag: 0.33,
  yawAccel: 11,
  armour: 115,
  dirt: { speed: 0.8, grip: 0.9 },
};

export const CARS: readonly CarDef[] = [SHERSHEN, SKAT, BUKSYR, KASHALOT];
/** Самый широкий кузов: под него оставляем проезд между ловушками и ящиками. */
export const WIDEST = Math.max(...CARS.map((c) => c.width));
export type CarId = string;

export const carOf = (id: CarId): CarDef => CARS.find((c) => c.id === id) ?? SHERSHEN;
