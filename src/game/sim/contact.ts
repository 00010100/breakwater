import { cos, hypot, sin } from "./math";
import type { Vec2 } from "./spline";
import type { CarState } from "./types";

// Кто кого коснулся и когда. Везде ответ — доля такта от 0 до 1 или null.
// Проверяется весь путь за такт, поэтому на большой скорости ничего не
// проскакивает насквозь.

/** Кузов: где он был в начале такта, где сейчас и какого размера. */
export interface Hull {
  readonly car: CarState;
  readonly from: Vec2;
  readonly def: { readonly width: number; readonly length: number };
}

/** Скругление углов кузова, метры: такое же у него в физике. */
export const HULL_ROUND = 0.3;

/** Когда a → b впервые попадает в полосу ±half, и когда из неё выходит. null — ни разу. */
function slab(a: number, b: number, half: number): [number, number] | null {
  const d = b - a;
  if (Math.abs(d) < 1e-9) return Math.abs(a) <= half ? [0, 1] : null;
  const [t1, t2] = [(-half - a) / d, (half - a) / d];
  const enter = Math.max(0, Math.min(t1, t2));
  const leave = Math.min(1, Math.max(t1, t2));
  return enter <= leave ? [enter, leave] : null;
}

/** Когда все полосы заняты сразу. */
function overlap(spans: readonly ([number, number] | null)[]): number | null {
  let enter = 0;
  let leave = 1;
  for (const span of spans) {
    if (!span) return null;
    enter = Math.max(enter, span[0]);
    leave = Math.min(leave, span[1]);
  }
  return enter <= leave ? enter : null;
}

/** Точка глазами машины: вправо и вперёд от её середины. */
function local(heading: number, x: number, y: number): [number, number] {
  const [fx, fy] = [sin(heading), cos(heading)];
  return [x * fy - y * fx, x * fx + y * fy];
}

/**
 * Где отрезок from → to входит в кузов, расширенный на radius. Считается
 * относительно машины, которая за этот такт тоже сдвинулась. still — машина
 * стоит там, где она сейчас: так считается мгновенный выстрел.
 */
export function enterCar({ car, from: was, def }: Hull, from: Vec2, to: Vec2, radius: number, still = false): number | null {
  const start = still ? car : was;
  const [ax, ay] = local(car.heading, from.x - start.x, from.y - start.y);
  const [bx, by] = local(car.heading, to.x - car.x, to.y - car.y);
  return overlap([slab(ax, bx, def.width / 2 + radius), slab(ay, by, def.length / 2 + radius)]);
}

/** Где отрезок from → to входит в круг. Начало уже внутри — 0. */
export function enterCircle(center: Vec2, radius: number, from: Vec2, to: Vec2): number | null {
  const [fx, fy] = [from.x - center.x, from.y - center.y];
  const c = fx * fx + fy * fy - radius * radius;
  if (c <= 0) return 0;
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const a = dx * dx + dy * dy;
  const b = fx * dx + fy * dy;
  const under = b * b - a * c;
  if (a === 0 || b >= 0 || under < 0) return null;
  const t = (-b - Math.sqrt(under)) / a;
  return t <= 1 ? t : null;
}

/** Когда кузов со скруглёнными углами подошёл к точке ближе radius. */
export function reachPoint({ car, from, def }: Hull, at: Vec2, radius: number): number | null {
  const [ax, ay] = local(car.heading, at.x - from.x, at.y - from.y);
  const [bx, by] = local(car.heading, at.x - car.x, at.y - car.y);
  const [w, l] = [def.width / 2 - HULL_ROUND, def.length / 2 - HULL_ROUND];
  const r = radius + HULL_ROUND;
  // Далеко: дальше можно не считать.
  if (Math.min(hypot(ax, ay), hypot(bx, by)) - hypot(bx - ax, by - ay) > hypot(w, l) + r) return null;
  let first: number | null = null;
  const note = (t: number | null) => {
    if (t !== null && (first === null || t < first)) first = t;
  };
  note(overlap([slab(ax, bx, w + r), slab(ay, by, l)]));
  note(overlap([slab(ax, bx, w), slab(ay, by, l + r)]));
  for (const x of [-w, w]) for (const y of [-l, l]) note(enterCircle({ x, y }, r, { x: ax, y: ay }, { x: bx, y: by }));
  return first;
}

/** Прямоугольник на дороге: length — вдоль heading. */
export interface Patch extends Vec2 {
  heading: number;
  width: number;
  length: number;
}

/** Когда машина заехала на пятно: передним бампером, задним или боком. track — ширина по внешним краям колёс. */
export function reachPatch({ car, from, def }: Hull, patch: Patch, track: number): number | null {
  const [w, l] = [track / 2, def.length / 2];
  const [pw, pl] = [patch.width / 2, patch.length / 2];
  const near = hypot(w, l) + hypot(pw, pl) + hypot(car.x - from.x, car.y - from.y);
  if (hypot(car.x - patch.x, car.y - patch.y) > near) return null;
  // Два прямоугольника не касаются, пока их разделяет хотя бы одна из четырёх осей.
  const turn = car.heading - patch.heading;
  const [c, s] = [Math.abs(cos(turn)), Math.abs(sin(turn))];
  const [ax, ay] = local(car.heading, from.x - patch.x, from.y - patch.y);
  const [bx, by] = local(car.heading, car.x - patch.x, car.y - patch.y);
  const [px, py] = local(patch.heading, from.x - patch.x, from.y - patch.y);
  const [qx, qy] = local(patch.heading, car.x - patch.x, car.y - patch.y);
  return overlap([
    slab(ax, bx, w + pw * c + pl * s),
    slab(ay, by, l + pw * s + pl * c),
    slab(px, qx, pw + w * c + l * s),
    slab(py, qy, pl + w * s + l * c),
  ]);
}
