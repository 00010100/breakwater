import { WIDEST } from "./cars";

// Оружие и правила боя. Метры, секунды, радианы. Стартовые гипотезы для тестов.

/** Передний модуль: летит прямо и не доворачивает. */
export interface RocketDef {
  kind: "rocket";
  cooldown: number;
  damage: number;
  speed: number;
  /** Ракета исчезает, пролетев столько метров или прожив столько секунд: что раньше. */
  range: number;
  life: number;
  /** Насколько ракету можно довернуть на цель в момент пуска, в каждую сторону. */
  assist: number;
  /** Половина толщины при проверке попадания. */
  radius: number;
}

/** Передний модуль: три заряда дроби веером, попадают сразу. */
export interface ShotgunDef {
  kind: "shotgun";
  cooldown: number;
  /** Урон одного заряда дроби. */
  damage: number;
  pellets: number;
  range: number;
  /** Угол крайних зарядов от прямой. Чем ближе цель, тем больше их в неё попадёт. */
  spread: number;
  /** Половина толщины заряда при проверке попадания. */
  radius: number;
}

/** Задний модуль: скользкое пятно вдоль дороги. Лежит до конца гонки и действует при каждом заезде. */
export interface OilDef {
  kind: "oil";
  cooldown: number;
  /** Поперёк и вдоль дороги. */
  width: number;
  length: number;
  /** Какую долю продольной скорости машина теряет сразу. */
  loss: number;
  /** Медленнее этого, м/с, скорость сразу не падает. */
  slow: number;
  /** Сколько секунд колёса в масле и какие доли тяги и бокового сцепления остаются. */
  slide: number;
  thrust: number;
  grip: number;
  /** Столько секунд с попадания новое масло на машину не действует. */
  block: number;
}

/** Задний модуль: взводится и ждёт до конца гонки. Чужую ракету ловит с первого же такта. */
export interface MineDef {
  kind: "mine";
  cooldown: number;
  damage: number;
  /** Расстояние от мины до середины машины. */
  radius: number;
  arm: number;
  /** Ракета, пролетевшая не дальше этого от мины, взрывается вместе с ней. */
  catch: number;
}

export type FrontDef = RocketDef | ShotgunDef;
export type RearDef = OilDef | MineDef;
export type FrontId = FrontDef["kind"];
export type TrapId = RearDef["kind"];
export type ModuleId = FrontId | TrapId;

/** Модули на машине: один спереди, один сзади. Таймер у каждого свой, заряды общие. */
export interface Loadout {
  front: FrontDef;
  rear: RearDef;
}

export const ROCKET: RocketDef = {
  kind: "rocket",
  cooldown: 2.5,
  damage: 50,
  speed: 72,
  range: 180,
  life: 3,
  assist: (5 * Math.PI) / 180,
  radius: 0.25,
};

export const SHOTGUN: ShotgunDef = {
  kind: "shotgun",
  cooldown: 2,
  damage: 12,
  pellets: 3,
  range: 13,
  spread: (11 * Math.PI) / 180,
  radius: 0.35,
};

export const FRONTS: { readonly rocket: RocketDef; readonly shotgun: ShotgunDef } = {
  rocket: ROCKET,
  shotgun: SHOTGUN,
};

export const TRAPS: { readonly oil: OilDef; readonly mine: MineDef } = {
  oil: { kind: "oil", cooldown: 4, width: 3, length: 5, loss: 0.18, slow: 15 / 3.6, slide: 0.9, thrust: 0.45, grip: 0.55, block: 1.5 },
  mine: { kind: "mine", cooldown: 5, damage: 45, radius: 3, arm: 0.6, catch: 1.4 },
};

export const COMBAT = {
  /** Первые секунды после зелёного сигнала оружие не работает. */
  lockSeconds: 3,
  energy: { max: 3, start: 2, rechargeSeconds: 9 },
  /** Линия круга возвращает часть брони, если столько секунд перед ней не было урона. Финиш не лечит. */
  lapRepair: { armour: 20, quietSeconds: 5 },
  /** Попадание, которое не пробило броню. */
  hit: { speed: 0.9, gap: 0.5 },
  /**
   * Пробой: скорость один раз падает до доли от прежней, потом seconds секунд
   * мотор тянет вполсилы, а руль и тормоз прежние. С такой тягой машина не едет
   * быстрее 55 % своего предела. Защита считается с момента попадания.
   */
  breach: { speed: 0.55, seconds: 1.2, thrust: 0.3, immunity: 2 },
  /**
   * Ловушки не перекрывают дорогу: на любом отрезке такой длины остаётся
   * прямой проезд не уже самой широкой машины с запасом полметра.
   */
  passage: { width: WIDEST + 0.5, length: 14 },
} as const;

/** Полуширина, которую ловушка занимает поперёк дороги для кузова самой широкой машины. */
export const trapHalfWidth = (def: RearDef): number => (def.kind === "oil" ? def.width / 2 : def.radius - WIDEST / 2);

export const MODULES: Readonly<Record<ModuleId, FrontDef | RearDef>> = { ...FRONTS, ...TRAPS };
export const FRONT_IDS: readonly FrontId[] = ["rocket", "shotgun"];
export const TRAP_IDS: readonly TrapId[] = ["oil", "mine"];
export const MODULE_IDS: readonly ModuleId[] = [...FRONT_IDS, ...TRAP_IDS];

export const isFront = (id: ModuleId): id is FrontId => id === "rocket" || id === "shotgun";
