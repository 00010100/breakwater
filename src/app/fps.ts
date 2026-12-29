/** Счётчик кадров: среднее FPS и худший кадр за полсекунды. */
export class FpsCounter {
  private frames = 0;
  private elapsed = 0;
  private worst = 0;
  fps = 0;
  worstMs = 0;

  tick(frameSeconds: number): boolean {
    this.frames += 1;
    this.elapsed += frameSeconds;
    this.worst = Math.max(this.worst, frameSeconds);
    if (this.elapsed < 0.5) return false;
    this.fps = this.frames / this.elapsed;
    this.worstMs = this.worst * 1000;
    this.frames = 0;
    this.elapsed = 0;
    this.worst = 0;
    return true;
  }
}
