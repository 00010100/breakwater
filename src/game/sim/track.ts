import { CRATE_LANE } from "../content/items";
import type { ChargeStripDef, CrateRowDef, TrackDef, TrackPoint } from "../content/types";
import { cos, hypot, sin } from "./math";
import { above, FLOOR, type Footing, footing, type Ground, REACH, type Vec3 } from "./relief";
import { Path, type PathSample, type Vec2 } from "./spline";

export const MAIN = "main";

/** Стена. Дорога всегда справа по ходу точек. */
export interface Wall {
  id: string;
  points: Vec2[];
  closed: boolean;
  /** 0 — земля, 1 — мост: стены другого этажа машина не задевает. */
  level: 0 | 1;
  /** Высота дороги у каждой точки. */
  feet: number[];
}

/** Обрыв поперёк дороги: сверху через него прыгают, снизу он стена. a → b — дорога внизу справа. */
export interface Ledge {
  a: Vec2;
  b: Vec2;
  /** Высота верхнего края. */
  top: number;
}

/** Настил моста: участок пути, под которым проходит другая дорога. */
export interface Deck {
  path: string;
  from: number;
  to: number;
  /** Высота настила посередине. */
  z: number;
}

/** Отрезок ворот поперёк дороги и направление, в котором их нужно пройти. */
export interface GateSegment {
  a: Vec2;
  b: Vec2;
  tx: number;
  ty: number;
  z: number;
}

export interface Gate {
  at: number;
  /** Один отрезок на главном пути или по отрезку на каждой ветке. */
  segments: GateSegment[];
}

export interface TrackBranch {
  id: string;
  from: number;
  to: number;
  path: Path;
  /** 1 — ветка справа от главного пути, -1 — слева. */
  side: 1 | -1;
}

export interface TrackLocation {
  /** "main" или id ветки. */
  path: string;
  /** Метры по этому пути. */
  s: number;
  /** Сдвиг вправо от центра пути. */
  offset: number;
  /** Прогресс по кругу в метрах главного пути. Обе ветки приведены к одному отрезку. */
  progress: number;
}

/** Ряд ящиков: места равномерно по ширине дороги. */
export interface CrateRow extends CrateRowDef {
  spots: (Required<Vec3> & { offset: number })[];
}

export interface Track {
  def: TrackDef;
  main: Path;
  branches: TrackBranch[];
  walls: Wall[];
  /** Все отрезки стен подряд: ax, ay, bx, by. Для ракеты и прямой видимости. */
  wallSegments: Float64Array;
  /** Высота дороги у каждого отрезка стены. null — трасса плоская. */
  wallFeet: Float64Array | null;
  /** У трассы есть высоты. */
  relief: boolean;
  decks: Deck[];
  ledges: Ledge[];
  gates: Gate[];
  strips: ChargeStripDef[];
  rows: CrateRow[];
}

/** Шаг точек стены, метры. */
const WALL_STEP = 2;
/** Ширина носа острова между ветками. */
const ISLAND_NOSE = 2.6;

/** Точка на краю дороги. side: 1 — правый край, -1 — левый. */
const edgePoint = (path: Path, s: number, side: number): Vec2 =>
  path.offsetPoint(s, side * path.at(s).halfWidth);

/** Точки края дороги от from до to. side: 1 — правый край, -1 — левый. */
function edge(path: Path, from: number, to: number, side: number): Vec2[] {
  const n = Math.max(1, Math.round(Math.abs(to - from) / WALL_STEP));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) out.push(edgePoint(path, from + ((to - from) * i) / n, side));
  return out;
}

const signedArea = (pts: Vec2[]) =>
  pts.reduce((sum, p, i) => {
    const q = pts[(i + 1) % pts.length];
    return sum + (p.x * q.y - q.x * p.y) / 2;
  }, 0);

/** Полукруг от a к b, выпуклый в сторону dir. */
function nose(a: Vec2, b: Vec2, dir: Vec2): Vec2[] {
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  const r = hypot(b.x - a.x, b.y - a.y) / 2;
  const ux = (a.x - cx) / r;
  const uy = (a.y - cy) / r;
  const out: Vec2[] = [];
  for (let i = 1; i < 6; i++) {
    const t = (Math.PI * i) / 6;
    out.push({
      x: cx + (ux * cos(t) + dir.x * sin(t)) * r,
      y: cy + (uy * cos(t) + dir.y * sin(t)) * r,
    });
  }
  return out;
}

/** Остров между главным путём и веткой: там, где дороги уже разошлись. */
function island(main: Path, branch: TrackBranch): Vec2[] {
  const { path, side } = branch;
  const inner: { s: number; at: number; p: Vec2 }[] = [];
  const n = Math.round(path.length / WALL_STEP);
  for (let i = 0; i <= n; i++) {
    const s = (path.length * i) / n;
    const p = edgePoint(path, s, -side);
    const on = main.project(p.x, p.y);
    const gap = side * on.offset - main.at(on.s).halfWidth;
    if (gap >= ISLAND_NOSE) inner.push({ s, at: on.s, p });
  }
  if (inner.length < 3) return [];
  const first = inner[0];
  const last = inner[inner.length - 1];
  const branchEdge = inner.map((q) => q.p);
  const mainEdge = edge(main, last.at, first.at, side);
  const back = main.at(first.at);
  const ahead = main.at(last.at);
  const pts = [
    ...branchEdge,
    ...nose(branchEdge[branchEdge.length - 1], mainEdge[0], { x: ahead.tx, y: ahead.ty }),
    ...mainEdge,
    ...nose(mainEdge[mainEdge.length - 1], branchEdge[0], { x: -back.tx, y: -back.ty }),
  ];
  // Против часовой стрелки: дорога снаружи, то есть справа по ходу точек.
  return signedArea(pts) > 0 ? pts : pts.reverse();
}

/** Высота дороги у точки острова: у той из двух, что ближе. */
function footOf(main: Path, branch: Path, { x, y }: Vec2): number {
  if (!main.profile) return 0;
  const [a, b] = [main, branch].map((path) => ({ path, ...path.project(x, y) }));
  const near = a.distance - a.path.at(a.s).halfWidth < b.distance - b.path.at(b.s).halfWidth ? a : b;
  return near.path.ground(near.s).z;
}

function gateSegment(path: Path, s: number): GateSegment {
  const p = path.at(s);
  // Ворота немного шире дороги, чтобы их нельзя было обойти вдоль стены.
  const w = p.halfWidth + 0.5;
  return {
    a: path.offsetPoint(s, -w),
    b: path.offsetPoint(s, w),
    tx: p.tx,
    ty: p.ty,
    z: path.ground(s).z,
  };
}

/** Начало или конец ветки: та же дорога, что и у главного пути. */
const joint = (p: PathSample): TrackPoint => ({
  x: p.x,
  y: p.y,
  width: p.halfWidth * 2,
  verge: p.halfWidth - p.paved,
});

/** Точка внешней стены, высота дороги и метр главного пути рядом с ней. */
interface Post extends Vec2 {
  z: number;
  at: number;
}

/** Разрезать замкнутую стену на куски по этажам. Соседние куски сходятся в одной точке. */
function byLevel(id: string, posts: readonly Post[], decks: readonly Deck[]): Wall[] {
  const levelOf = (at: number): 0 | 1 => (decks.some((d) => d.path === MAIN && at >= d.from && at < d.to) ? 1 : 0);
  const n = posts.length;
  const level = (i: number) => levelOf(posts[i % n].at);
  const start = posts.findIndex((_, i) => level(i) !== level((i + n - 1) % n));
  const wall = (part: readonly Post[], name: string, closed: boolean, on: 0 | 1): Wall => ({ id: name, points: part.map(({ x, y }) => ({ x, y })), closed, level: on, feet: part.map((p) => p.z) });
  if (start < 0) return [wall(posts, id, true, level(0))];
  const parts: { on: 0 | 1; posts: Post[] }[] = [];
  for (let i = start; i <= start + n; i++) {
    const post = posts[i % n];
    const last = parts.at(-1);
    last?.posts.push(post);
    if (last?.on !== level(i) && i < start + n) parts.push({ on: level(i), posts: [post] });
  }
  return parts.map((p, i) => wall(p.posts, i === 0 ? id : `${id}-${i}`, false, p.on));
}

export function buildTrack(def: TrackDef): Track {
  const main = new Path(def.points, undefined, def.heights);

  const branches: TrackBranch[] = def.branches.map((b) => {
    const start = main.at(b.from);
    const end = main.at(b.to);
    const path = new Path(
      [
        joint(start),
        ...b.points,
        joint(end),
      ],
      { start: { x: start.tx, y: start.ty }, end: { x: end.tx, y: end.ty } },
      def.heights && (b.heights ?? [{ at: 0, z: main.ground(b.from).z }]),
    );
    const mid = path.at(path.length / 2);
    const side = main.project(mid.x, mid.y).offset >= 0 ? 1 : -1;
    return { id: b.id, from: b.from, to: b.to, path, side };
  });

  // Внешние стены. На развилке край со стороны ветки проходит по самой ветке.
  const outline = (side: 1 | -1): Post[] => {
    const own = branches.filter((b) => b.side === side).sort((a, b) => a.from - b.from);
    const pts: Post[] = [];
    const stretch = (path: Path, from: number, to: number, first: number, last: number) => {
      const line = edge(path, from, to, side);
      line.slice(0, -1).forEach((p, i) => {
        const k = i / (line.length - 1);
        const s = from + (to - from) * k;
        pts.push({ ...p, z: path.profile ? path.ground(s, side * path.at(s).halfWidth).z : 0, at: first + (last - first) * k });
      });
    };
    let s = 0;
    for (const b of own) {
      stretch(main, s, b.from, s, b.from);
      stretch(b.path, 0, b.path.length, b.from, b.to);
      s = b.to;
    }
    stretch(main, s, main.length, s, main.length);
    return pts;
  };
  const decks: Deck[] = (def.decks ?? []).map((d) => {
    const path = d.path === MAIN ? main : branches.find((b) => b.id === d.path)!.path;
    return { ...d, z: path.ground((d.from + d.to) / 2).z };
  });
  const walls: Wall[] = [...byLevel("left", outline(-1), decks), ...byLevel("right", outline(1).reverse(), decks)];
  for (const b of branches) {
    const pts = island(main, b);
    if (pts.length > 0) walls.push({ id: `island-${b.id}`, points: pts, closed: true, level: 0, feet: pts.map((p) => footOf(main, b.path, p)) });
  }

  const gates: Gate[] = def.gates.map((at) => {
    const segments = [gateSegment(main, at)];
    for (const b of branches) {
      if (at > b.from && at < b.to) {
        const t = (at - b.from) / (b.to - b.from);
        segments.push(gateSegment(b.path, t * b.path.length));
      }
    }
    return { at, segments };
  });

  // Соседние точки стены парами. У замкнутой последняя соединена с первой.
  const pairs = walls.flatMap(({ points, closed, feet }) =>
    (closed ? points : points.slice(0, -1)).map((a, i) => ({ a, b: points[(i + 1) % points.length], foot: feet[i] })),
  );
  const wallSegments = Float64Array.from(pairs.flatMap(({ a, b }) => [a.x, a.y, b.x, b.y]));
  const relief = def.heights !== undefined;
  const rows = def.crates.map((row): CrateRow => {
    const { paved } = main.at(row.at);
    const n = paved * 2 >= 4 * CRATE_LANE.width + 2 * CRATE_LANE.side ? 4 : 3;
    const spots = Array.from({ length: n }, (_, i) => {
      const offset = paved * ((2 * i + 1) / n - 1);
      return { offset, ...main.spot(row.at, offset) };
    });
    return { ...row, spots };
  });
  const ledges = [{ id: MAIN, path: main }, ...branches].flatMap(({ path }) =>
    (path.profile?.cliffs ?? []).map(({ at, top }): Ledge => {
      const w = path.at(at).halfWidth + 1;
      return { a: path.offsetPoint(at, w), b: path.offsetPoint(at, -w), top };
    }),
  );

  const wallFeet = relief ? Float64Array.from(pairs, (p) => p.foot) : null;
  return { def, main, branches, walls, wallSegments, wallFeet, relief, decks, ledges, gates, strips: [...def.strips], rows };
}

/** Стена заслоняет то, что проходит не выше и не ниже этого от дороги у её подножия, метры. */
const WALL_SPAN = [-3, 4.5] as const;

/**
 * Первая стена на отрезке from → to: доля отрезка 0–1 или null, если путь
 * свободен. Стены другого этажа не мешают.
 */
export function firstWall(track: Track, from: Vec3, to: Vec3): number | null {
  const w = track.wallSegments;
  const feet = track.wallFeet;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const minX = Math.min(from.x, to.x);
  const maxX = Math.max(from.x, to.x);
  const minY = Math.min(from.y, to.y);
  const maxY = Math.max(from.y, to.y);
  let first: number | null = null;
  for (let i = 0; i < w.length; i += 4) {
    const ax = w[i];
    const ay = w[i + 1];
    const bx = w[i + 2];
    const by = w[i + 3];
    if ((ax < minX && bx < minX) || (ax > maxX && bx > maxX)) continue;
    if ((ay < minY && by < minY) || (ay > maxY && by > maxY)) continue;
    const ex = bx - ax;
    const ey = by - ay;
    const cross = dx * ey - dy * ex;
    if (cross === 0) continue;
    const t = ((ax - from.x) * ey - (ay - from.y) * ex) / cross;
    const u = ((ax - from.x) * dy - (ay - from.y) * dx) / cross;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && (first === null || t < first)) {
      if (feet) {
        const h = (from.z ?? 0) + above(to, from) * t - feet[i / 4];
        if (h < WALL_SPAN[0] || h > WALL_SPAN[1]) continue;
      }
      first = t;
    }
  }
  return first;
}

/** Настил между from и to: доля отрезка, на которой линия проходит сквозь него, или null. */
export function firstDeck(track: Track, from: Vec3, to: Vec3): number | null {
  let first: number | null = null;
  for (const deck of track.decks) {
    // Низ настила: машина на мосту стоит выше него, под мостом — ниже.
    const under = deck.z - 0.4;
    const [a, b] = [(from.z ?? 0) - under, (to.z ?? 0) - under];
    if (a * b >= 0) continue;
    const t = a / (a - b);
    const path = pathOf(track, deck.path);
    const { s, distance } = path.project(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, deck.z);
    if (s < deck.from || s > deck.to || distance > path.at(s).halfWidth + 1) continue;
    if (first === null || t < first) first = t;
  }
  return first;
}

/** Точка на трассе вместе с местом на ней. */
export interface Placed extends Vec3 {
  location?: TrackLocation;
}

/** Линия взгляда идёт на такой высоте над дорогой, метры. */
const EYE = 1;

/** Гребень дороги между двумя точками одного пути закрывает одну от другой. */
function crested(track: Track, from: Placed, to: Placed): boolean {
  const [a, b] = [from.location, to.location];
  if (!a || !b || a.path !== b.path) return false;
  const path = pathOf(track, a.path);
  let run = b.s - a.s;
  if (path.closed) run -= path.length * Math.round(run / path.length);
  const steps = Math.floor(Math.abs(run) / 4);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if ((from.z ?? 0) + above(to, from) * t + EYE < path.ground(a.s + run * t).z) return true;
  }
  return false;
}

/** Видно ли to из from: между ними нет ни стены, ни настила моста, ни гребня. */
export const sees = (track: Track, from: Placed, to: Placed): boolean =>
  firstWall(track, from, to) === null && (!track.relief || (firstDeck(track, from, to) === null && !crested(track, from, to)));

export const pathOf = (track: Track, id: string): Path =>
  track.branches.find((b) => b.id === id)?.path ?? track.main;

/** Поверхность дороги в этом месте. */
export const groundAt = (track: Track, at: TrackLocation): Readonly<Ground> => pathOf(track, at.path).ground(at.s, at.offset);

/** Плоскость дороги под этим местом. */
export function footingOf(track: Track, at: TrackLocation): Readonly<Footing> {
  if (!track.relief) return FLOOR;
  const { tx, ty } = pathOf(track, at.path).at(at.s);
  return footing(groundAt(track, at), tx, ty);
}

/** Стены каких этажей сейчас рядом с машиной: 1 — земля, 2 — мост, 3 — въезд на него. */
export function levelsNear(track: Track, { path, s }: TrackLocation): number {
  for (const deck of track.decks) {
    if (deck.path !== path || s < deck.from - RAMP_NEAR || s > deck.to + RAMP_NEAR) continue;
    return s > deck.from + RAMP_NEAR && s < deck.to - RAMP_NEAR ? 2 : 3;
  }
  return 1;
}
/** Ближе этого к началу или концу моста машина касается стен обоих этажей, метры. */
const RAMP_NEAR = 9;

/** Где находится точка: ближайший путь, метры по нему и общий прогресс. z — высота: на мосту и под ним дороги разные. */
export function locate(track: Track, x: number, y: number, z?: number): TrackLocation {
  // Этажи различаем только там, где они есть.
  const height = track.decks.length > 0 ? z : undefined;
  const m = track.main.project(x, y, height);
  if (m.distance === Infinity) return locate(track, x, y);
  let best: TrackLocation = { path: MAIN, s: m.s, offset: m.offset, progress: m.s };
  let bestK = m.distance / track.main.at(m.s).halfWidth;
  for (const b of track.branches) {
    const p = b.path.project(x, y, height);
    const k = p.distance / b.path.at(p.s).halfWidth;
    // У начала и конца пути совпадают, там главный путь важнее.
    if (k < bestK - 0.05) {
      bestK = k;
      best = {
        path: b.id,
        s: p.s,
        offset: p.offset,
        progress: b.from + (p.s / b.path.length) * (b.to - b.from),
      };
    }
  }
  return best;
}

/**
 * На сколько метров точка сошла с покрытия на грунт. Минус — ещё на дороге,
 * минус бесконечность — обочины здесь нет. У развилки дороги перекрываются,
 * поэтому считается ближайшая.
 */
export function offPavement(track: Track, at: TrackLocation, x: number, y: number, z?: number): number {
  const p = pathOf(track, at.path).at(at.s);
  if (p.halfWidth === p.paved) return -Infinity;
  let off = Math.abs(at.offset) - p.paved;
  if (off <= 0) return off;
  for (const path of [track.main, ...track.branches.map((b) => b.path)]) {
    const q = path.project(x, y, track.decks.length > 0 ? z : undefined);
    off = Math.min(off, q.distance - path.at(q.s).paved);
  }
  return off;
}

/**
 * Пересечение ворот за такт. Возвращает долю такта (0–1), если ворота
 * пройдены в правильном направлении, иначе null.
 */
export function crossGate(gate: Gate, from: Vec2, to: Vec3): number | null {
  for (const { a, b, tx, ty, z } of gate.segments) {
    // Ворота на другом этаже.
    if (Math.abs((to.z ?? 0) - z) > REACH.level[1]) continue;
    // Сторона линии для одной и той же точки всегда одинакова, поэтому точка
    // ровно на линии засчитывается один раз: ни пропуска, ни двойного счёта.
    const before = (from.x - a.x) * tx + (from.y - a.y) * ty;
    const after = (to.x - a.x) * tx + (to.y - a.y) * ty;
    if (before >= 0 || after < 0) continue;
    const t = before / (before - after);
    const px = from.x + (to.x - from.x) * t;
    const py = from.y + (to.y - from.y) * t;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const u = ((px - a.x) * ex + (py - a.y) * ey) / (ex * ex + ey * ey);
    if (u >= 0 && u <= 1) return t;
  }
  return null;
}
