// Оружие и правила боя. Метры, секунды, радианы. Стартовые гипотезы для тестов.

/** Передний модуль: летит прямо и не доворачивает. */
export interface RocketDef {
  kind: "rocket";
  cooldown: number;
  damage: number;
  speed: number;
  range: number;
  /** Насколько ракету можно довернуть на цель в момент пуска, в каждую сторону. */
  assist: number;
  /** Половина толщины при проверке попадания. */
  radius: number;
}

/** Задний модуль: скользкое пятно вдоль дороги. */
export interface OilDef {
  kind: "oil";
  cooldown: number;
  /** Поперёк и вдоль дороги. */
  width: number;
  length: number;
  life: number;
  /** Какая доля бокового сцепления остаётся. */
  grip: number;
  slide: number;
  /** Столько секунд с попадания новое масло на машину не действует. */
  block: number;
}

/** Задний модуль: взводится и ждёт. */
export interface MineDef {
  kind: "mine";
  cooldown: number;
  damage: number;
  /** Расстояние от мины до середины машины. */
  radius: number;
  arm: number;
  life: number;
  /** Сколько мин одной машины лежит на трассе одновременно. */
  limit: number;
}

export type FrontDef = RocketDef;
export type RearDef = OilDef | MineDef;
export type TrapId = RearDef["kind"];

/** Модули на машине: один спереди, один сзади. Таймер у каждого свой, заряды общие. */
export interface Loadout {
  front: FrontDef;
  rear: RearDef;
}

export const ROCKET: RocketDef = {
  kind: "rocket",
  cooldown: 2.5,
  damage: 40,
  speed: 50,
  range: 45,
  assist: (7 * Math.PI) / 180,
  radius: 0.25,
};

export const TRAPS: { readonly oil: OilDef; readonly mine: MineDef } = {
  oil: { kind: "oil", cooldown: 4, width: 3, length: 5, life: 5, grip: 0.55, slide: 0.7, block: 1.5 },
  mine: { kind: "mine", cooldown: 5, damage: 45, radius: 3, arm: 0.6, life: 10, limit: 2 },
};

export const COMBAT = {
  /** Первые секунды после зелёного сигнала оружие не работает. */
  lockSeconds: 3,
  energy: { max: 3, start: 2, rechargeSeconds: 9 },
  /** Сколько брони возвращает линия круга. */
  lapRepair: 30,
  /** Попадание, которое не пробило броню. */
  hit: { speed: 0.9, gap: 0.5 },
  /**
   * Пробой: скорость падает до доли от прежней и не растёт, пока идёт seconds,
   * но ниже minSpeed (м/с) не опускается. Защита считается с момента попадания.
   */
  breach: { speed: 0.55, seconds: 1.2, minSpeed: 8, immunity: 2 },
  /**
   * Ловушки не перекрывают дорогу: на любом отрезке такой длины остаётся
   * прямой проезд не уже width. Ширина машины 1,9 м.
   */
  passage: { width: 3.2, length: 14 },
} as const;

/** Полуширина, которую ловушка занимает поперёк дороги для кузова машины. */
export const trapHalfWidth = (def: RearDef, carWidth: number): number =>
  def.kind === "oil" ? def.width / 2 : def.radius - carWidth / 2;
