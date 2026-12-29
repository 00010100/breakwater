/** Ниже этого среднего FPS полная графика считается слишком тяжёлой. */
const ENOUGH = 42;
const WINDOW_SECONDS = 2.5;
/** Столько плохих окон подряд нужно, чтобы не сработать на разовой заминке. */
const BAD_WINDOWS = 2;

/** Следит за кадрами заезда и один раз советует упростить графику. */
export class FrameWatch {
  private frames = 0;
  private seconds = 0;
  private bad = 0;

  reset(): void {
    this.frames = 0;
    this.seconds = 0;
    this.bad = 0;
  }

  /** Возвращает true, когда пора упростить графику. */
  tick(frameSeconds: number): boolean {
    this.frames += 1;
    this.seconds += frameSeconds;
    if (this.seconds < WINDOW_SECONDS) return false;
    this.bad = this.frames / this.seconds < ENOUGH ? this.bad + 1 : 0;
    this.frames = 0;
    this.seconds = 0;
    return this.bad === BAD_WINDOWS;
  }
}
