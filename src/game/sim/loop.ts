import { SIM_DT } from "./sim";

/** Сколько тактов можно догнать за один кадр после зависания. */
const MAX_CATCH_UP_STEPS = 5;

/**
 * Аккумулятор фиксированного шага. Не знает про DOM: время передаётся снаружи.
 * Возвращает долю шага для интерполяции рендера.
 */
export class FixedStepLoop {
  private accumulator = 0;
  private readonly onStep: () => void;

  constructor(onStep: () => void) {
    this.onStep = onStep;
  }

  advance(frameSeconds: number): number {
    this.accumulator += Math.max(0, frameSeconds);
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < MAX_CATCH_UP_STEPS) {
      this.onStep();
      this.accumulator -= SIM_DT;
      steps += 1;
    }
    if (steps === MAX_CATCH_UP_STEPS && this.accumulator >= SIM_DT) {
      // Слишком отстали: сбрасываем лишнее время, не пытаемся догнать.
      this.accumulator = 0;
    }
    return this.accumulator / SIM_DT;
  }

  /** После возврата из фона или паузы. */
  reset(): void {
    this.accumulator = 0;
  }
}
