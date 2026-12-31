import balance from "./balance.json";
import { WIDEST } from "./cars";

// Оружие и правила боя. Метры, секунды, радианы. Стартовые гипотезы для тестов.
// Числа мины и масла лежат в balance.json: это файл игрового задания, его можно
// править, не трогая код.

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

/** Удар, который тормозит: какая доля хода остаётся сразу, а потом сколько секунд мотор тянет слабо. */
export interface Drag {
  keep: number;
  thrust: number;
  seconds: number;
}

/** Задний модуль: скользкое пятно по следу машины. Лежит до конца гонки и действует при каждом заезде. */
export interface OilDef {
  kind: "oil";
  cooldown: number;
  /** Поперёк и вдоль следа. */
  width: number;
  length: number;
  /** Зазор от заднего бампера до ближнего края. */
  behind: number;
  /** Медленнее этого, м/с, пятно не тормозит и не разворачивает. */
  slow: number;
  drag: Drag;
  /** Сколько секунд шины скользят и какая доля бокового сцепления остаётся. За fade последних секунд она возвращается. */
  slide: number;
  grip: number;
  fade: number;
  /** Толчок, который уводит нос: сколько секунд и на сколько радиан самое большее. */
  twist: { seconds: number; most: number };
  /** Столько секунд с попадания новое масло на машину не действует. */
  block: number;
}

/** Задний модуль: ждёт до конца гонки, готова сразу. Чужую ракету ловит с первого же такта. */
export interface MineDef {
  kind: "mine";
  cooldown: number;
  damage: number;
  /** Зазор от заднего бампера до середины мины. */
  behind: number;
  /** Мина срабатывает, когда чужой кузов ближе этого к её середине. */
  radius: number;
  drag: Drag;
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

const { mine, oil } = balance;
export const TRAPS: { readonly oil: OilDef; readonly mine: MineDef } = {
  oil: {
    kind: "oil",
    cooldown: 4,
    width: 3,
    length: oil.lengthMeters,
    behind: oil.nearEdgeBehindBumperMeters,
    slow: 15 / 3.6,
    drag: { keep: oil.speedMultiplier, thrust: oil.accelerationMultiplier, seconds: oil.slowSeconds },
    slide: oil.slideSeconds,
    grip: oil.lateralGripMultiplier,
    fade: 0.25,
    twist: { seconds: oil.steeringImpulseSeconds, most: (oil.maxForcedYawDegrees * Math.PI) / 180 },
    block: oil.retriggerDelaySeconds,
  },
  mine: {
    kind: "mine",
    cooldown: 5,
    damage: mine.damage,
    behind: mine.centerBehindBumperMeters,
    // Едущего по соседней полосе, это 2,6 м вбок, мина не задевает.
    radius: 1.2,
    drag: { keep: mine.speedMultiplier, thrust: mine.accelerationMultiplier, seconds: mine.slowSeconds },
    catch: 1.4,
  },
};

export const COMBAT = {
  /** Первые секунды после зелёного сигнала оружие не работает. */
  lockSeconds: 3,
  energy: { max: 3, start: 2, rechargeSeconds: 9 },
  /** Линия круга возвращает часть брони, если столько секунд перед ней не было урона. Финиш не лечит. */
  lapRepair: { armour: 20, quietSeconds: 5 },
  /** Попадание, которое не пробило броню: доля хода, которая остаётся. */
  hit: { speed: 0.9 },
  /**
   * Несколько ударов за столько секунд тормозят как один, самый сильный, от
   * скорости до первого. Урон при этом считается каждый.
   */
  blowSeconds: 0.4,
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

/** Полуширина ловушки поперёк следа: ближе к её середине чужой борт уже в ней. */
export const trapHalfWidth = (def: RearDef): number => (def.kind === "oil" ? def.width / 2 : def.radius);

export const MODULES: Readonly<Record<ModuleId, FrontDef | RearDef>> = { ...FRONTS, ...TRAPS };
export const FRONT_IDS: readonly FrontId[] = ["rocket", "shotgun"];
export const TRAP_IDS: readonly TrapId[] = ["oil", "mine"];
export const MODULE_IDS: readonly ModuleId[] = [...FRONT_IDS, ...TRAP_IDS];

export const isFront = (id: ModuleId): id is FrontId => id === "rocket" || id === "shotgun";
