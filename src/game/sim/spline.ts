import type { HeightPoint, TrackPoint } from "../content/types";
import { atan2, hypot } from "./math";
import { type Ground, LEVEL, Profile, REACH, type Vec3 } from "./relief";

export interface Vec2 {
  x: number;
  y: number;
}

/** Точка пути с направлением движения. */
export interface PathSample extends Vec2 {
  /** Единичный вектор вперёд. */
  tx: number;
  ty: number;
  /** Кривизна, 1/м. Плюс — поворот вправо, минус — влево. */
  curvature: number;
  /** От середины до борта. */
  halfWidth: number;
  /** От середины до края покрытия: дальше до борта грунт. */
  paved: number;
}

/** Шаг выборки пути, метры. */
const SAMPLE_STEP = 1;
const DENSE_PER_SPAN = 48;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Метод прогонки для трёхдиагональной системы. */
function solveTridiagonal(a: number[], b: number[], c: number[], d: number[]): number[] {
  const n = d.length;
  const cp = new Array<number>(n);
  const dp = new Array<number>(n);
  cp[0] = c[0] / b[0];
  dp[0] = d[0] / b[0];
  for (let i = 1; i < n; i++) {
    const m = b[i] - a[i] * cp[i - 1];
    cp[i] = c[i] / m;
    dp[i] = (d[i] - a[i] * dp[i - 1]) / m;
  }
  const x = new Array<number>(n);
  x[n - 1] = dp[n - 1];
  for (let i = n - 2; i >= 0; i--) x[i] = dp[i] - cp[i] * x[i + 1];
  return x;
}

/** Касательные замкнутого кубического сплайна (кривизна непрерывна и в точке замыкания). */
function closedTangents(v: number[], h: number[]): number[] {
  const n = v.length;
  const a: number[] = [];
  const b: number[] = [];
  const c: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n; i++) {
    const hp = h[(i + n - 1) % n];
    const hn = h[i];
    a.push(1 / hp);
    b.push(2 / hp + 2 / hn);
    c.push(1 / hn);
    d.push(
      (3 * (v[i] - v[(i + n - 1) % n])) / (hp * hp) + (3 * (v[(i + 1) % n] - v[i])) / (hn * hn),
    );
  }
  // Циклическая система: формула Шермана — Моррисона.
  const alpha = c[n - 1];
  const beta = a[0];
  const gamma = -b[0];
  const bb = b.slice();
  bb[0] = b[0] - gamma;
  bb[n - 1] = b[n - 1] - (alpha * beta) / gamma;
  const x = solveTridiagonal(a, bb, c, d);
  const u = new Array<number>(n).fill(0);
  u[0] = gamma;
  u[n - 1] = alpha;
  const z = solveTridiagonal(a, bb, c, u);
  const f = (x[0] + (beta * x[n - 1]) / gamma) / (1 + z[0] + (beta * z[n - 1]) / gamma);
  return x.map((xi, i) => xi - f * z[i]);
}

/** Касательные сплайна с заданными направлениями на концах. */
function clampedTangents(v: number[], h: number[], first: number, last: number): number[] {
  const n = v.length;
  const a = [0];
  const b = [1];
  const c = [0];
  const d = [first];
  for (let i = 1; i < n - 1; i++) {
    const hp = h[i - 1];
    const hn = h[i];
    a.push(1 / hp);
    b.push(2 / hp + 2 / hn);
    c.push(1 / hn);
    d.push((3 * (v[i] - v[i - 1])) / (hp * hp) + (3 * (v[i + 1] - v[i])) / (hn * hn));
  }
  a.push(0);
  b.push(1);
  c.push(0);
  d.push(last);
  return solveTridiagonal(a, b, c, d);
}

/** Путь с равномерной выборкой по длине. */
export class Path {
  readonly samples: PathSample[];
  readonly length: number;
  readonly closed: boolean;
  /** Точное расстояние между соседними точками выборки. */
  readonly step: number;
  /** Высоты. null — путь плоский. */
  readonly profile: Profile | null;
  /** Высота каждой точки выборки. */
  private readonly heights: Float64Array | null;

  /** ends — направления в начале и конце незамкнутого пути. */
  constructor(points: readonly TrackPoint[], ends?: { start: Vec2; end: Vec2 }, heights?: readonly HeightPoint[]) {
    this.closed = !ends;
    const n = points.length;
    const spans = this.closed ? n : n - 1;
    const h: number[] = [];
    for (let i = 0; i < spans; i++) {
      const p = points[i];
      const q = points[(i + 1) % n];
      h.push(hypot(q.x - p.x, q.y - p.y));
    }
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const mx = ends ? clampedTangents(xs, h, ends.start.x, ends.end.x) : closedTangents(xs, h);
    const my = ends ? clampedTangents(ys, h, ends.start.y, ends.end.y) : closedTangents(ys, h);

    // Густая выборка, чтобы измерить длину.
    const dense: { x: number; y: number; w: number; v: number; s: number }[] = [];
    let s = 0;
    for (let i = 0; i < spans; i++) {
      const j = (i + 1) % n;
      for (let k = i === 0 ? 0 : 1; k <= DENSE_PER_SPAN; k++) {
        const t = k / DENSE_PER_SPAN;
        const t2 = t * t;
        const t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1;
        const h10 = (t3 - 2 * t2 + t) * h[i];
        const h01 = -2 * t3 + 3 * t2;
        const h11 = (t3 - t2) * h[i];
        const x = h00 * xs[i] + h10 * mx[i] + h01 * xs[j] + h11 * mx[j];
        const y = h00 * ys[i] + h10 * my[i] + h01 * ys[j] + h11 * my[j];
        const w = lerp(points[i].width, points[j].width, smooth(t));
        const v = lerp(points[i].verge ?? 0, points[j].verge ?? 0, smooth(t));
        const prev = dense[dense.length - 1];
        if (prev) s += hypot(x - prev.x, y - prev.y);
        dense.push({ x, y, w, v, s });
      }
    }
    this.length = s;

    const count = Math.max(4, Math.round(s / SAMPLE_STEP));
    this.step = s / count;
    const total = this.closed ? count : count + 1;
    const pos: { x: number; y: number; w: number; v: number }[] = [];
    let k = 0;
    for (let i = 0; i < total; i++) {
      const at = Math.min(i * this.step, s);
      while (k < dense.length - 2 && dense[k + 1].s < at) k++;
      const p = dense[k];
      const q = dense[k + 1];
      const t = q.s > p.s ? (at - p.s) / (q.s - p.s) : 0;
      pos.push({ x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t), w: lerp(p.w, q.w, t), v: lerp(p.v, q.v, t) });
    }

    const at = (i: number) =>
      this.closed ? pos[(i + total) % total] : pos[Math.min(total - 1, Math.max(0, i))];
    this.samples = pos.map((p, i) => {
      const a = at(i - 1);
      const b = at(i + 1);
      let tx = b.x - a.x;
      let ty = b.y - a.y;
      if (ends && i === 0) ({ x: tx, y: ty } = ends.start);
      if (ends && i === total - 1) ({ x: tx, y: ty } = ends.end);
      const len = hypot(tx, ty);
      return { x: p.x, y: p.y, tx: tx / len, ty: ty / len, curvature: 0, halfWidth: p.w / 2, paved: p.w / 2 - p.v };
    });
    // Кривизна по изменению направления на отрезке ±3 м.
    const R = 3;
    this.samples.forEach((sample, i) => {
      const a = this.sampleAt(i - R);
      const b = this.sampleAt(i + R);
      const turn = atan2(a.ty * b.tx - a.tx * b.ty, a.tx * b.tx + a.ty * b.ty);
      sample.curvature = turn / (2 * R * this.step);
    });
    this.profile = heights ? new Profile(heights, this.length, this.closed) : null;
    this.heights = this.profile && Float64Array.from(this.samples, (_, i) => this.profile!.at(i * this.step).z);
  }

  private sampleAt(i: number): PathSample {
    const n = this.samples.length;
    return this.samples[this.closed ? ((i % n) + n) % n : Math.min(n - 1, Math.max(0, i))];
  }

  /** Привести расстояние к диапазону пути. */
  wrap(s: number): number {
    if (!this.closed) return Math.min(this.length, Math.max(0, s));
    return ((s % this.length) + this.length) % this.length;
  }

  /** Точка на расстоянии s от начала. */
  at(s: number): PathSample {
    const f = this.wrap(s) / this.step;
    const i = Math.floor(f);
    const t = f - i;
    const a = this.sampleAt(i);
    const b = this.sampleAt(i + 1);
    const tx = lerp(a.tx, b.tx, t);
    const ty = lerp(a.ty, b.ty, t);
    const len = hypot(tx, ty) || 1;
    return {
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      tx: tx / len,
      ty: ty / len,
      curvature: lerp(a.curvature, b.curvature, t),
      halfWidth: lerp(a.halfWidth, b.halfWidth, t),
      paved: lerp(a.paved, b.paved, t),
    };
  }

  /** Точка со сдвигом вправо от центральной линии. */
  offsetPoint(s: number, offset: number): Vec2 {
    const p = this.at(s);
    return { x: p.x + p.ty * offset, y: p.y - p.tx * offset };
  }

  /** Поверхность дороги на метре s, в offset метрах вправо от середины. */
  ground(s: number, offset = 0): Readonly<Ground> {
    if (!this.profile) return LEVEL;
    const g = this.profile.at(this.wrap(s));
    return offset === 0 || g.bank === 0 ? g : { ...g, z: g.z - g.bank * offset };
  }

  /** Та же точка, что offsetPoint, вместе с высотой дороги. */
  spot(s: number, offset: number): Required<Vec3> {
    return { ...this.offsetPoint(s, offset), z: this.ground(s, offset).z };
  }

  /** Ближайшая точка пути: расстояние от начала и сдвиг вправо. z — только на этой высоте: у моста под ним своя дорога. */
  project(x: number, y: number, z?: number): { s: number; offset: number; distance: number } {
    let best = 0;
    let bestD = Infinity;
    const heights = z === undefined ? null : this.heights;
    for (let i = 0; i < this.samples.length; i++) {
      if (heights && Math.abs(heights[i] - z!) > REACH.level[1]) continue;
      const p = this.samples[i];
      const px = p.x - x;
      const py = p.y - y;
      const d = px * px + py * py;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    const p = this.samples[best];
    const dx = x - p.x;
    const dy = y - p.y;
    const along = Math.min(this.step, Math.max(-this.step, dx * p.tx + dy * p.ty));
    const offset = dx * p.ty - dy * p.tx;
    return { s: this.wrap(best * this.step + along), offset, distance: Math.sqrt(bestD) };
  }
}
