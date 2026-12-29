// Симуляция работает в плоскости x/y (метры, секунды, радианы).
// Рендер отображает x/y симуляции в x/z мира Three.js.
// Здесь нет зависимостей от DOM или Three.js.

/** Команды одного такта. Человек и бот формируют одинаковые команды. */
export interface Commands {
  /** Руль: -1 — влево, 1 — вправо. */
  steer: number;
  /** Тормоз. При торможении автогаз отключается. */
  brake: boolean;
}

export interface CarState {
  x: number;
  y: number;
  /** Направление носа, радианы. 0 — вдоль +y. */
  heading: number;
  /** Скорость в мировых координатах, м/с. */
  vx: number;
  vy: number;
  /** Текущий угол руля после ограничений, радианы. */
  steerAngle: number;
}

export interface SimState {
  tick: number;
  time: number;
  car: CarState;
}

export const createCommands = (): Commands => ({ steer: 0, brake: false });
