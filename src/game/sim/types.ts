// Симуляция работает в плоскости x/y (метры, секунды, радианы).
// Рендер отображает x/y симуляции в x/z мира Three.js.
// Здесь нет зависимостей от DOM или Three.js.
import type { DropRow, Swap } from "../content/drops";
import type { ItemId } from "../content/items";
import type { TrapId } from "../content/weapons";

/** Команды одного такта. Человек и бот формируют одинаковые команды. */
export interface Commands {
  /** Руль: -1 — влево, 1 — вправо. */
  steer: number;
  /** Тормоз. При торможении автогаз отключается. */
  brake: boolean;
  /** Вернуть машину на последнюю безопасную точку. */
  reset: boolean;
  /** Выстрелить передним модулем. */
  fire: boolean;
  /** Сбросить ловушку заднего модуля. */
  trap: boolean;
  /** Применить предмет из третьего слота. */
  boost: boolean;
  /** Выбросить предмет: слот снова свободен, на дорогу ничего не падает. */
  dump: boolean;
}

/** Модули из гаража: передний и задний. Заряды у них общие. */
export type ModuleSlot = "front" | "rear";
/** Все три слота. В третьем — подобранный предмет. */
export type Slot = ModuleSlot | "item";
/** Чем попали. */
export type Cause = "rocket" | "shotgun" | "mine" | "oil" | "impulse" | "interceptor" | "emp";
/** Почему слот не сработал. */
export type Denial = "locked" | "energy" | "cooldown" | "empty" | "full" | "breach" | "jammed" | "room" | "air";
/** hit — броня выдержала, breach — пробой, immune — машина под защитой после пробоя, blocked — погасил щит. */
export type HitResult = "hit" | "breach" | "immune" | "blocked";
/** Попадание подействовало. */
export const landed = (result: HitResult): boolean => result === "hit" || result === "breach";

export interface CarState {
  x: number;
  y: number;
  /** Высота колёс и скорость подъёма, метры и м/с. На плоской трассе — нули. */
  z: number;
  vz: number;
  /** Сколько секунд машина в воздухе. 0 — на дороге. */
  air: number;
  /** Направление носа, радианы. 0 — вдоль +y, по часовой стрелке. */
  heading: number;
  /** Скорость в мировых координатах, м/с. */
  vx: number;
  vy: number;
  /** Угловая скорость по часовой стрелке, рад/с. */
  yawRate: number;
  /** Положение руля от -1 до 1. */
  steer: number;
  /** Доля газа, 0–1: после тормоза тяга возвращается не сразу. */
  throttle: number;
  /** Машина сейчас прижата к стене. */
  touchingWall: boolean;
  /** Сколько секунд длится нынешняя серия контакта с бортом. */
  scrape: number;
}

export interface LapRecord {
  /** Время круга, секунды. */
  time: number;
  /** Сколько раз машина коснулась стен. */
  touches: number;
  /** Полосы подзарядки, пройденные за круг. */
  strips: number;
  /** Возвраты на трассу. */
  returns: number;
  /** Проехан в одиночку и с ускорением за это: в рекорд не идёт. */
  eased: boolean;
}

export interface RaceState {
  /** Текущий круг, с 1. 0 — линия старта ещё не пересечена. */
  lap: number;
  /** Номер следующих обязательных ворот. */
  nextGate: number;
  /** Время с начала текущего круга. */
  lapTime: number;
  touches: number;
  strips: string[];
  /** Для каждого ряда ящиков: на каком проезде машина брала из него в последний раз. 0 — ещё ни разу. */
  taken: number[];
  /** «Шаленство» уже выпадало: за гонку оно одно, даже если его выбросили. */
  frenzied: boolean;
  /** Подборов подряд без ускорения, пока машина далеко позади всех. */
  dry: number;
  /** Осталась на трассе одна и получила ускорение за это: такой круг не рекорд. */
  eased: boolean;
  returns: number;
  laps: LapRecord[];
  best: number | null;
  /** Время гонки с зелёного сигнала, секунды. */
  time: number;
  /** Время гонки на каждых пройденных воротах: по ним считается отрыв. */
  splits: number[];
  /** Время финиша. null — машина ещё едет. */
  finish: number | null;
}

/** Чем кончилось попадание. */
export interface Impact {
  cause: Cause;
  result: HitResult;
  /** Сколько брони снято на самом деле. Перед пробоем это остаток, а не весь урон. */
  damage: number;
  /** Какую долю хода сняло сразу. */
  slowed: number;
}

/** Как взяли ящик: кузовом или выстрелом. */
export type Grab = "body" | "rocket";

/** Предмет из ящика: что выпало, почему и при каких условиях. */
export interface Pickup {
  item: ItemId;
  /** Что выпало по таблице, и почему вместо него достался другой предмет. */
  rolled: ItemId;
  why: Swap | null;
  /** Ряд на трассе и строка таблицы шансов. */
  row: string;
  chances: DropRow;
  /** Место в момент касания и отставание от соперника впереди, секунды. */
  place: number;
  gap: number | null;
  how: Grab;
}

/** Событие одной машины. */
export type SimEvent =
  | { type: "lap"; record: LapRecord }
  | { type: "strip"; id: string }
  | { type: "touch" }
  | { type: "bump" }
  | { type: "finish" }
  | { type: "return" }
  /** Колёса оторвались от дороги и снова её коснулись: сколько секунд летела и как быстро падала. */
  | { type: "leap" }
  | { type: "land"; air: number; fall: number }
  /** Заряд восстановился сам. */
  | { type: "charge" }
  | { type: "denied"; slot: Slot; reason: Denial }
  /** Предмет из ящика лёг в третий слот. */
  | ({ type: "pickup" } & Pickup)
  /** Предмет выброшен, слот свободен. */
  | { type: "dumped"; item: ItemId }
  /** Предмет в слоте сменился сам: лидеру «Шаленство» не положено, а в одиночку воевать не с кем. */
  | { type: "swapped"; from: ItemId; item: ItemId; why: "leader" | "alone" }
  /** «Шаленство» кончилось. */
  | { type: "calmed" }
  /** В эту машину попали. by — чья атака. */
  | ({ type: "hurt"; by: string } & Impact)
  /** Эта машина попала в машину target. */
  | ({ type: "scored"; target: string } & Impact)
  /** Своя мина поймала ракету машины from. */
  | { type: "intercept"; from: string }
  /** Свою ракету поймала мина машины by. */
  | { type: "intercepted"; by: string }
  /** Своя волна сбила ракету машины from. */
  | { type: "swatted"; from: string }
  /** Свой разряд ЭМИ прошёл: на скольких соперников из скольких он подействовал. */
  | { type: "discharged"; hits: number; of: number }
  /** Линия круга или ремкомплект вернули часть брони. */
  | { type: "patched"; armour: number }
  /** Пробой закончился, броня снова полная. */
  | { type: "repaired" };

/** Событие в точке трассы: для эффектов и звука. z — высота дороги в ней. */
export type WorldEvent =
  | { type: "launch"; x: number; y: number; z?: number; by: string }
  /** Выстрел дробью: куда долетел каждый заряд и попал ли он в машину. */
  | { type: "shot"; x: number; y: number; z?: number; heading: number; by: string; ends: { x: number; y: number; z?: number; hit: boolean }[] }
  | { type: "drop"; x: number; y: number; z?: number; by: string; trap: TrapId }
  /** Машина открыла ящик. */
  | { type: "crate"; x: number; y: number; z?: number; by: string; how: Grab }
  /** Машина применила предмет. */
  | { type: "use"; x: number; y: number; z?: number; by: string; item: ItemId }
  /** Разряд ЭМИ: до этого было только предупреждение. */
  | { type: "discharge"; x: number; y: number; z?: number; by: string }
  /** Волна машины by сбила ракету машины of. */
  | { type: "swat"; x: number; y: number; z?: number; by: string; of: string }
  /** Мина машины by взорвалась вместе с ракетой машины of. */
  | { type: "intercept"; x: number; y: number; z?: number; by: string; of: string; cause: "rocket" | "interceptor" }
  /** Взрыв. by — чьё это было оружие, hit — рядом оказалась машина, wall — ракета врезалась в стену. */
  | { type: "blast"; x: number; y: number; z?: number; by: string; cause: "rocket" | "mine" | "interceptor"; hit: boolean; wall?: true };

/** Нажатия, которые срабатывают один раз. */
export type Presses = Omit<Commands, "steer" | "brake">;
export const noPresses = (): Presses => ({ reset: false, fire: false, trap: false, boost: false, dump: false });
export const createCommands = (): Commands => ({ steer: 0, brake: false, ...noPresses() });
