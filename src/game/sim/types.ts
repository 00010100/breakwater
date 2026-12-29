// Симуляция работает в плоскости x/y (метры, секунды, радианы).
// Рендер отображает x/y симуляции в x/z мира Three.js.
// Здесь нет зависимостей от DOM или Three.js.

/** Команды одного такта. Человек и бот формируют одинаковые команды. */
export interface Commands {
  /** Руль: -1 — влево, 1 — вправо. */
  steer: number;
  /** Тормоз. При торможении автогаз отключается. */
  brake: boolean;
  /** Вернуть машину на последнюю безопасную точку. */
  reset: boolean;
}

export interface CarState {
  x: number;
  y: number;
  /** Направление носа, радианы. 0 — вдоль +y, по часовой стрелке. */
  heading: number;
  /** Скорость в мировых координатах, м/с. */
  vx: number;
  vy: number;
  /** Угловая скорость по часовой стрелке, рад/с. */
  yawRate: number;
  /** Положение руля от -1 до 1. */
  steer: number;
  /** Машина сейчас прижата к стене. */
  touchingWall: boolean;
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

export type SimEvent =
  | { type: "lap"; record: LapRecord }
  | { type: "strip"; id: string }
  | { type: "touch" }
  | { type: "bump" }
  | { type: "finish" }
  | { type: "return" };

export const createCommands = (): Commands => ({ steer: 0, brake: false, reset: false });
