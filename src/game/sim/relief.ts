import type { HeightPoint } from "../content/types";
import type { Vec2 } from "./spline";

// Высота дороги. Физика кузова остаётся плоской, а высота считается рядом с
// ней: какая под колёсами поверхность, с какой скоростью машина поднимается и
// где она сейчас, на дороге или в полёте. На ровных трассах всё это — нули, и
// заезд идёт в точности как раньше.

/** Ускорение свободного падения, м/с². */
export const GRAVITY = 9.81;
/** Ход подвески: пока дорога не дальше этого под колёсами, машина держится за неё, метры. */
export const TRAVEL = 0.1;

/** Точка в пространстве. z — высота дороги под предметом, а не его середины: на ровной трассе это 0. */
export interface Vec3 extends Vec2 {
  z?: number;
}

/** Поверхность в одной точке дороги. */
export interface Ground {
  z: number;
  /** Продольный уклон, метры на метр. Плюс — вверх по ходу. */
  slope: number;
  /** Поперечный наклон. Плюс — правый край ниже, как в правом повороте. */
  bank: number;
}

export const LEVEL: Readonly<Ground> = { z: 0, slope: 0, bank: 0 };

/** Продольный профиль пути. Между точками высота идёт плавно, без изломов; две точки на одном метре — обрыв. */
export class Profile {
  private readonly points: readonly Required<HeightPoint>[];

  /** length — длина пути: у замкнутого после последней точки снова идёт первая. */
  constructor(points: readonly HeightPoint[], length: number, closed: boolean) {
    const list = points.map((p) => ({ slope: 0, bank: 0, ...p }));
    if (closed) list.push({ ...list[0], at: length + list[0].at });
    if (list[0].at > 0) list.unshift({ ...(closed ? list[list.length - 2] : list[0]), at: closed ? list[list.length - 2].at - length : 0 });
    this.points = list;
  }

  at(s: number): Ground {
    const { points } = this;
    let i = 0;
    while (i < points.length - 2 && points[i + 1].at <= s) i++;
    const a = points[i];
    const b = points[i + 1];
    if (!b || s >= b.at) return { z: (b ?? a).z, slope: (b ?? a).slope, bank: (b ?? a).bank };
    const h = b.at - a.at;
    const t = Math.max(0, (s - a.at) / h);
    const [t2, rise] = [t * t, b.z - a.z];
    // Кривая через две точки с заданными уклонами на концах.
    const z = a.z + rise * t2 * (3 - 2 * t) + h * (a.slope * t * (1 - t) * (1 - t) - b.slope * t2 * (1 - t));
    const slope = (6 * rise * t * (1 - t)) / h + a.slope * (1 - t) * (1 - 3 * t) + b.slope * t * (3 * t - 2);
    return { z, slope, bank: a.bank + (b.bank - a.bank) * t2 * (3 - 2 * t) };
  }

  /** Где дорога обрывается вниз: метр, верх и низ. */
  get cliffs(): { at: number; top: number; bottom: number }[] {
    return this.points.flatMap((p, i) => {
      const q = this.points[i + 1];
      return q && q.at === p.at ? [{ at: p.at, top: p.z, bottom: q.z }] : [];
    });
  }
}

/** Насколько a выше b. */
export const above = (a: Vec3, b: Vec3): number => (a.z ?? 0) - (b.z ?? 0);

/** На каких высотах одно задевает другое: от и до, насколько первое выше второго, метры. */
export const REACH = {
  /** Машина и мина: низкий прыжок от неё не спасает. */
  mine: [-0.8, 0.45],
  /** Машина и ящик, он высотой с метр. */
  crate: [-1, 1.1],
  /** Ракета и кузов, ракета и мина, ракета и ящик. */
  shot: [-1.2, 1.3],
  /** Два кузова. */
  cars: [-1.15, 1.15],
  /** Всё, что дальше, — уже другой этаж. */
  level: [-3.5, 3.5],
} as const;

/** Насколько выстрел на старте доворачивает по высоте, метры на метр: дальше цель выше или ниже прицела. */
export const AIM_CLIMB = 0.17;
/** Наклон линии от from к to на этом расстоянии. */
export const climbTo = (from: Vec3, to: Vec3, distance: number): number => above(to, from) / Math.max(1, distance);

export const meets = (a: Vec3, b: Vec3, [low, high]: readonly [number, number]): boolean => {
  const d = above(a, b);
  return d >= low && d <= high;
};

/** Кусок дороги под предметом: высота и насколько она растёт на метр по x и по y. Нужен картинке. */
export interface Footing {
  z: number;
  gx: number;
  gy: number;
}
export const FLOOR: Readonly<Footing> = { z: 0, gx: 0, gy: 0 };

/** Плоскость дороги в точке, где путь идёт вдоль (tx, ty). */
export const footing = ({ z, slope, bank }: Readonly<Ground>, tx: number, ty: number): Footing => ({ z, gx: slope * tx - bank * ty, gy: slope * ty + bank * tx });
