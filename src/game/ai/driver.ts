import type { CarDef } from "../content/cars";
import { clamp, localVelocity, maxYawRate } from "../sim/car";
import { MAIN, pathOf, type Track, type TrackLocation } from "../sim/track";
import type { CarState, Commands } from "../sim/types";

export interface DriverOptions {
  /** Ветка на развилке: "main" или id ветки. */
  route: string;
  /** Линия: сдвиг вправо от центра дороги, метры. Может зависеть от места на трассе. */
  line: (path: string, s: number) => number;
  /** Насколько близко к пределу сцепления проходить повороты. */
  pace: number;
  /** Не тормозить совсем. */
  neverBrake: boolean;
}

/**
 * Простой водитель: целится в точку впереди и тормозит перед поворотом.
 * Формирует те же команды, что и человек. Нужен для автопроверок трассы,
 * из него же вырастут боты.
 */
export class Driver {
  private readonly track: Track;
  private readonly car: CarDef;
  private readonly options: DriverOptions;

  constructor(track: Track, car: CarDef, options: Partial<DriverOptions> = {}) {
    this.track = track;
    this.car = car;
    this.options = { route: MAIN, line: () => 0, pace: 0.9, neverBrake: false, ...options };
  }

  /** Место на выбранном маршруте в d метрах впереди. */
  private ahead(at: TrackLocation, d: number): { path: string; s: number } {
    const branch = this.track.branches.find((b) => b.id === this.options.route);
    let { path, s } = at;
    s += d;
    if (path !== MAIN) {
      const b = this.track.branches.find((q) => q.id === path)!;
      return s <= b.path.length ? { path, s } : { path: MAIN, s: b.to + s - b.path.length };
    }
    if (branch && at.s <= branch.from + 5 && s > branch.from) {
      const on = s - branch.from;
      if (on <= branch.path.length) return { path: branch.id, s: on };
      return { path: MAIN, s: branch.to + on - branch.path.length };
    }
    return { path, s };
  }

  drive(car: CarState, at: TrackLocation, out: Commands): void {
    const { forward } = localVelocity(car);
    const speed = Math.max(0, forward);

    const reach = 6 + 10 * clamp(speed / this.car.maxSpeed, 0, 1);
    const goal = this.ahead(at, reach);
    const p = pathOf(this.track, goal.path).offsetPoint(goal.s, this.options.line(goal.path, goal.s));
    const dx = p.x - car.x;
    const dy = p.y - car.y;
    let angle = Math.atan2(dx, dy) - car.heading;
    angle = Math.atan2(Math.sin(angle), Math.cos(angle));
    // Угловая скорость, с которой дуга приведёт в точку.
    const wanted = (2 * Math.sin(angle) * Math.max(speed, 3)) / Math.hypot(dx, dy);
    out.steer = clamp(wanted / Math.max(0.1, maxYawRate(this.car, Math.max(speed, 3), false)), -1, 1);
    if (Math.abs(angle) > Math.PI / 2) out.steer = Math.sign(angle);

    out.brake = false;
    out.reset = false;
    if (this.options.neverBrake) return;
    const stopping = (speed * speed) / (2 * this.car.brakeDecel) + 6;
    for (let d = 0; d <= stopping; d += 2) {
      const q = this.ahead(at, d);
      const bend = pathOf(this.track, q.path).at(q.s);
      const radius = 1 / Math.max(1e-4, Math.abs(bend.curvature));
      const limit = Math.sqrt(this.options.pace * this.car.grip * radius);
      if (speed > Math.sqrt(limit * limit + 2 * this.car.brakeDecel * 0.8 * d)) {
        out.brake = true;
        return;
      }
    }
  }
}
