import type { CarDef } from "../content/cars";
import type { ChargeStripDef, JumpDef } from "../content/types";
import { atan2, hypot } from "../sim/math";
import type { Ground, Vec3 } from "../sim/relief";
import type { Path, PathSample, Vec2 } from "../sim/spline";
import type { Rocket } from "../sim/arsenal";
import type { Racer } from "../sim/racer";
import { incoming, type Threat } from "../sim/threats";
import { MAIN, type Track, type TrackBranch, type TrackLocation } from "../sim/track";

/** Ближе к борту середину машины не вести, метры. */
const WALL_MARGIN = 1.9;
/** А к краю дороги, за которым грунтовая обочина, можно ближе. */
const VERGE_MARGIN = 1.1;
/** Шаг узлов, по которым подбирается линия, метры. */
const KNOT_STEP = 6;
const RELAX_STEPS = 3000;
/** Полуокно, на котором меряется кривизна линии, метры. */
const BEND_WINDOW = 4;

/** Место на маршруте: метры от начала круга и сдвиг вправо от центра дороги. */
export interface RoutePosition {
  r: number;
  offset: number;
}

/**
 * Замкнутый маршрут бота на один круг: главный путь или круг через ветку.
 * Поверх центральной линии строится гоночная: она шире входит в поворот
 * и срезает его внутри, поэтому радиус больше и тормозить нужно меньше.
 */
export class Route {
  readonly id: string;
  readonly length: number;
  private readonly track: Track;
  private readonly branch: TrackBranch | undefined;
  /** Гоночная линия с шагом около метра: сдвиг вправо и кривизна. */
  private readonly line: { offset: number; curvature: number }[];
  private readonly step: number;

  constructor(track: Track, id: string) {
    this.track = track;
    this.id = id;
    this.branch = track.branches.find((b) => b.id === id);
    const b = this.branch;
    this.length = track.main.length + (b ? b.path.length - (b.to - b.from) : 0);
    const n = Math.round(this.length);
    this.step = this.length / n;
    this.line = this.buildLine(n);
  }

  /** Полосы подзарядки на этом маршруте. */
  get strips(): readonly ChargeStripDef[] {
    return this.track.strips.filter((q) => this.along(q.path, q.from) !== null);
  }

  /** Самая близкая по времени ракета, которая летит в машину. */
  incoming(rockets: readonly Rocket[], me: Racer): Threat | null {
    return rockets.length > 0 ? (incoming(this.track, rockets, me)[0] ?? null) : null;
  }

  /** Трамплин на этом маршруте. */
  get jump(): JumpDef | null {
    return this.track.def.jumps?.find((j) => this.along(j.path, j.lip) !== null) ?? null;
  }

  /** Метр главного пути, где маршрут уходит на ветку. */
  get forkAt(): number {
    return this.branch?.from ?? Infinity;
  }

  wrap(r: number): number {
    return ((r % this.length) + this.length) % this.length;
  }

  /** Насколько b впереди a, с учётом замкнутости круга. */
  ahead(a: number, b: number): number {
    const d = this.wrap(b - a);
    return d > this.length / 2 ? d - this.length : d;
  }

  /** Путь и метр на нём. */
  private on(r: number): { path: Path; s: number } {
    const s = this.wrap(r);
    const b = this.branch;
    if (!b || s <= b.from) return { path: this.track.main, s };
    const on = s - b.from;
    return on < b.path.length ? { path: b.path, s: on } : { path: this.track.main, s: b.to + on - b.path.length };
  }

  /** Центр дороги на маршруте. */
  center(r: number): PathSample {
    const { path, s } = this.on(r);
    return path.at(s);
  }

  /** Высота и наклон дороги. */
  ground(r: number, offset = 0): Readonly<Ground> {
    const { path, s } = this.on(r);
    return path.ground(s, offset);
  }

  point(r: number, offset: number): Vec2 {
    const p = this.center(r);
    return { x: p.x + p.ty * offset, y: p.y - p.tx * offset };
  }

  /** Самый большой сдвиг от центра, при котором машина не цепляет борт. */
  limit(r: number): number {
    const { halfWidth, paved } = this.center(r);
    return Math.max(0, Math.min(halfWidth - WALL_MARGIN, paved === halfWidth ? Infinity : paved - VERGE_MARGIN));
  }

  /** Сдвиг гоночной линии вправо от центра. */
  ideal(r: number): number {
    return this.sample(r).offset;
  }

  /**
   * Кривизна там, где едет бот. blend — насколько он держится гоночной линии:
   * 0 — центр дороги, 1 — точно по ней. shift — ещё сдвиг вправо, метры.
   */
  curvature(r: number, blend: number, shift: number): number {
    const center = this.center(r).curvature;
    const k = center + (this.sample(r).curvature - center) * blend;
    return k / Math.max(0.2, 1 - k * shift);
  }

  /**
   * Примерное время круга: сцепление ограничивает скорость в поворотах, тормоз и
   * мотор — перед ними и после. Нужно, чтобы сравнить ветки, а не угадать секунду.
   */
  lapSeconds({ maxSpeed, engineAccel, brakeDecel, grip }: CarDef, pace: number, blend: number): number {
    const { step } = this;
    const n = this.line.length;
    const v = Array.from({ length: n }, (_, i) =>
      Math.min(maxSpeed, Math.sqrt((pace * grip) / Math.max(1e-4, Math.abs(this.curvature(i * step, blend, 0))))),
    );
    // Дважды по кругу: начало зависит от конца.
    for (let i = 2 * n; i > 0; i--) {
      const next = v[i % n];
      v[(i - 1) % n] = Math.min(v[(i - 1) % n], Math.sqrt(next * next + 2 * brakeDecel * 0.8 * step));
    }
    for (let i = 0; i < 2 * n; i++) {
      const now = v[i % n];
      const k = now / maxSpeed;
      v[(i + 1) % n] = Math.min(v[(i + 1) % n], Math.sqrt(now * now + 2 * engineAccel * Math.max(0, 1 - k * k) * step));
    }
    return v.reduce((sum, speed) => sum + step / speed, 0);
  }

  private sample(r: number): { offset: number; curvature: number } {
    const f = this.wrap(r) / this.step;
    const i = Math.floor(f);
    const t = f - i;
    const n = this.line.length;
    const a = this.line[i % n];
    const b = this.line[(i + 1) % n];
    return {
      offset: a.offset + (b.offset - a.offset) * t,
      curvature: a.curvature + (b.curvature - a.curvature) * t,
    };
  }

  /** Метр маршрута для точки на пути трассы. null — маршрут там не проходит. */
  along(path: string, s: number): number | null {
    const b = this.branch;
    if (path === this.id && b) return b.from + s;
    if (path !== MAIN) return null;
    if (!b || s <= b.from) return s;
    return s >= b.to ? s + b.path.length - (b.to - b.from) : null;
  }

  /** Где машина на этом маршруте. null — она на другой ветке. */
  locate(at: TrackLocation, { x, y, z }: Vec3): RoutePosition | null {
    const { track, branch: b } = this;
    if (b && at.path === b.id) return { r: b.from + at.s, offset: at.offset };
    const other = track.branches.find((q) =>
      at.path === MAIN ? q === b && at.s > q.from && at.s < q.to : q.id === at.path,
    );
    if (!other) {
      const past = b && at.s >= b.to ? b.path.length - (b.to - b.from) : 0;
      return { r: at.s + past, offset: at.offset };
    }
    // У начала и конца развилки дороги общие: машина может числиться на соседней.
    const own = b ? b.path : track.main;
    const p = own.project(x, y, z);
    if (p.distance > own.at(p.s).halfWidth + 0.5) return null;
    return { r: b ? b.from + p.s : p.s, offset: p.offset };
  }

  /** Линия с наименьшей кривизной внутри дороги: узлы двигаются поперёк, пока изгиб не сгладится. */
  private buildLine(n: number): { offset: number; curvature: number }[] {
    const m = Math.round(this.length / KNOT_STEP);
    const gap = this.length / m;
    const knots = Array.from({ length: m }, (_, i) => ({
      c: this.center(i * gap),
      limit: this.limit(i * gap),
    }));
    const o = new Array<number>(m).fill(0);
    const x = knots.map((k) => k.c.x);
    const y = knots.map((k) => k.c.y);
    for (let step = 0; step < RELAX_STEPS; step++) {
      for (let i = 0; i < m; i++) {
        const [a, b, d, e] = [-2, -1, 1, 2].map((q) => (i + q + m) % m);
        // Четвёртая разность: насколько узел выбивается из плавной кривой.
        const gx = x[a] - 4 * x[b] + 6 * x[i] - 4 * x[d] + x[e];
        const gy = y[a] - 4 * y[b] + 6 * y[i] - 4 * y[d] + y[e];
        const { c, limit } = knots[i];
        const next = o[i] - (gx * c.ty - gy * c.tx) / 6;
        o[i] = Math.min(limit, Math.max(-limit, next));
        x[i] = c.x + c.ty * o[i];
        y[i] = c.y - c.tx * o[i];
      }
    }

    const offsets = Array.from({ length: n }, (_, i) => {
      const f = (i * this.step) / gap;
      const k = Math.floor(f);
      const t = f - k;
      const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((q) => o[(k + q + m) % m]);
      const smooth =
        p1 +
        0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
      const limit = this.limit(i * this.step);
      return Math.min(limit, Math.max(-limit, smooth));
    });
    const points = offsets.map((offset, i) => this.point(i * this.step, offset));
    const w = Math.round(BEND_WINDOW / this.step);
    return offsets.map((offset, i) => {
      const a = points[(i - w + n) % n];
      const p = points[i];
      const b = points[(i + w) % n];
      const turn = atan2(
        (p.y - a.y) * (b.x - p.x) - (p.x - a.x) * (b.y - p.y),
        (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y),
      );
      const run = (hypot(p.x - a.x, p.y - a.y) + hypot(b.x - p.x, b.y - p.y)) / 2;
      return { offset, curvature: turn / run };
    });
  }
}

/** Маршруты трассы: главный путь и по одному на каждую ветку. */
export const buildRoutes = (track: Track): Route[] =>
  [MAIN, ...track.branches.map((b) => b.id)].map((id) => new Route(track, id));
