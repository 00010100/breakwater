/** Сколько раз за минуту можно повторить дорогое действие. Помнит только этот процесс. */
export class Limiter {
  private readonly perMinute: number;
  private readonly used = new Map<string, number>();
  private window = 0;

  constructor(perMinute: number) {
    this.perMinute = perMinute;
  }

  allow(key: string, now = Date.now()): boolean {
    const window = Math.floor(now / 60_000);
    if (window !== this.window) {
      this.window = window;
      this.used.clear();
    }
    const n = (this.used.get(key) ?? 0) + 1;
    this.used.set(key, n);
    return n <= this.perMinute;
  }
}
