import { type CarDef, type CarId, carOf } from "./cars";
import { FRONTS, type FrontDef, type FrontId, type Loadout, type ModuleId, type RearDef, TRAPS, type TrapId } from "./weapons";

// Улучшения: три уровня вместе с базовым. Что именно меняется, задано здесь,
// цены лежат в economy.ts.

export type PartId = "engine" | "tyres" | "hull";
export const PART_IDS: readonly PartId[] = ["engine", "tyres", "hull"];
/** Уровень детали или модуля. 1 — базовый. */
export type Level = 1 | 2 | 3;
export const MAX_LEVEL = 3;

export type CarLevels = Readonly<Record<PartId, Level>>;
export const STOCK: CarLevels = { engine: 1, tyres: 1, hull: 1 };

/** Прибавка за один шаг. */
export const STEP = {
  /** Доля ускорения. */
  engine: 0.03,
  /** Доля бокового сцепления: насколько быстрее шины гасят скольжение. */
  tyres: 0.04,
  /** Единицы брони. */
  hull: 8,
  /** Доля перезарядки, которую убирает второй уровень модуля. */
  cooldown: 0.08,
} as const;

/** Машина с учётом купленных деталей. */
export function tuneCar(def: CarDef, levels: CarLevels): CarDef {
  const engine = 1 + STEP.engine * (levels.engine - 1);
  const tyres = 1 + STEP.tyres * (levels.tyres - 1);
  return {
    ...def,
    engineAccel: def.engineAccel * engine,
    grip: def.grip * tyres,
    slideGrip: def.slideGrip * tyres,
    armour: def.armour + STEP.hull * (levels.hull - 1),
  };
}

/** Уровень модуля и включена ли сменная настройка. Она открывается на третьем. */
export interface ModuleState {
  level: Level;
  alt: boolean;
}
export const BASIC: ModuleState = { level: 1, alt: false };

/** Настройка, которая платит перезарядкой: на столько модуль готовится дольше. */
export const ALT_COOLDOWN = 0.25;
/** Сменная настройка: что она меняет в модуле. Каждая чем-то платит. */
const ALTS: { readonly [K in ModuleId]: Partial<Extract<FrontDef | RearDef, { kind: K }>> } = {
  /** Дальняя: быстрее и дальше, но летит строго прямо. */
  rocket: { speed: 80, range: 260, life: 4, assist: 0 },
  /** Кучная: бьёт дальше узким пучком. */
  shotgun: { range: 18, spread: (5 * Math.PI) / 180 },
  /** Широкое: закрывает больше дороги, но перезаряжается дольше. */
  oil: { width: 4.8 },
  /** Быстрый взвод: годится против того, кто сидит на бампере, но перезаряжается дольше. */
  mine: { arm: 0.25 },
};
/** Ловушки лежат всю гонку, поэтому платят не временем жизни, а перезарядкой. */
const SLOWER: ReadonlySet<ModuleId> = new Set<ModuleId>(["oil", "mine"]);

function tuned<T extends FrontDef | RearDef>(def: T, { level, alt }: ModuleState): T {
  const changed = alt && level === MAX_LEVEL;
  return {
    ...def,
    ...(changed ? ALTS[def.kind] : {}),
    cooldown: def.cooldown * (level > 1 ? 1 - STEP.cooldown : 1) * (changed && SLOWER.has(def.kind) ? 1 + ALT_COOLDOWN : 1),
  };
}

export const tuneFront = (id: FrontId, state: ModuleState = BASIC): FrontDef => tuned<FrontDef>(FRONTS[id], state);
export const tuneTrap = (id: TrapId, state: ModuleState = BASIC): RearDef => tuned<RearDef>(TRAPS[id], state);

export const loadoutOf = (front: FrontId, rear: TrapId, states: Partial<Record<ModuleId, ModuleState>> = {}): Loadout => ({
  front: tuneFront(front, states[front]),
  rear: tuneTrap(rear, states[rear]),
});

/** Машина и модули названиями и уровнями: так их хранят и передают на сервер. */
export interface SetupSpec {
  car: CarId;
  levels: CarLevels;
  front: FrontId;
  rear: TrapId;
  /** Уровни модулей. Нет в списке — базовый. */
  modules: Partial<Record<ModuleId, ModuleState>>;
}

export const setupOf = ({ car, levels, front, rear, modules }: SetupSpec): { car: CarDef; loadout: Loadout } => ({
  car: tuneCar(carOf(car), levels),
  loadout: loadoutOf(front, rear, modules),
});

/** Секунды разгона с места до скорости v, м/с. Та же формула тяги, что в физике. */
export function sprintSeconds({ maxSpeed, engineAccel }: CarDef, v = 80 / 3.6): number {
  return (maxSpeed / engineAccel) * Math.atanh(v / maxSpeed);
}

/** Секунды, за которые шины гасят боковое скольжение v, м/с. */
export const recoverSeconds = ({ slideGrip }: CarDef, v = 8): number => v / slideGrip;
