/** Чувствительность: какой сдвиг пальца даёт полный руль, CSS px. */
export const TRAVELS = { soft: 60, standard: 48, quick: 36 } as const;
export type StickFeel = keyof typeof TRAVELS;

/** Доля хода, на которой палец просто лежит. */
const DEAD = 0.1;
/** За мёртвой зоной руль растёт плавно: мелкие поправки остаются мелкими. */
const CURVE = 1.25;
/** Меньше этого до края экрана — полный руль в ту сторону не выкрутить, CSS px. */
const LEAST_ROOM = 14;

/** Доля хода → руль. На полном ходу ровно ±1, как у клавиатуры. */
export function steerOf(x: number): number {
  const far = Math.min(1, Math.abs(x));
  return far <= DEAD ? 0 : Math.sign(x) * ((far - DEAD) / (1 - DEAD)) ** CURVE;
}

/** Что рисовать: где палец лёг и насколько сдвинут. */
export interface StickState {
  /** Точка первого касания, координаты окна. */
  readonly x: number;
  readonly y: number;
  /** Сдвиг ручки, доля хода от −1 до 1. */
  readonly shift: number;
  readonly steer: number;
  /** Палец лёг у самого края: влево почти некуда. */
  readonly cramped: boolean;
}

/**
 * Стик под пальцем. Нейтраль там, где палец коснулся экрана, и до отпускания не
 * двигается. Держит один палец: остальные касания его не меняют.
 */
export class Stick {
  feel: StickFeel;
  private finger: number | null = null;
  private start = { x: 0, y: 0 };
  /** Ход влево и вправо: у края экрана он короче. */
  private left = 0;
  private right = 0;
  private shift = 0;

  constructor(feel: StickFeel) {
    this.feel = feel;
  }

  get held(): boolean {
    return this.finger !== null;
  }

  /** null — палец не лежит. */
  get state(): StickState | null {
    if (this.finger === null) return null;
    const { start, shift } = this;
    return { ...start, shift, steer: this.steer, cramped: Math.min(this.left, this.right) <= LEAST_ROOM };
  }

  get steer(): number {
    return this.finger === null ? 0 : steerOf(this.shift);
  }

  /** from и to — края, до которых палец может дойти. */
  press(finger: number, x: number, y: number, from: number, to: number): boolean {
    if (this.held) return false;
    const travel = TRAVELS[this.feel];
    this.finger = finger;
    this.start = { x, y };
    this.left = Math.max(LEAST_ROOM, Math.min(travel, x - from));
    this.right = Math.max(LEAST_ROOM, Math.min(travel, to - x));
    this.shift = 0;
    return true;
  }

  move(finger: number, x: number): void {
    if (finger !== this.finger) return;
    const by = x - this.start.x;
    this.shift = Math.max(-1, Math.min(1, by / (by < 0 ? this.left : this.right)));
  }

  release(finger: number): void {
    if (finger === this.finger) this.clear();
  }

  clear(): void {
    this.finger = null;
    this.shift = 0;
  }
}
