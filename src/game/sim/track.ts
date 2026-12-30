import type { ItemId } from "../content/items";
import type { ChargeStripDef, PickupDef, TrackDef, TrackPoint } from "../content/types";
import { cos, hypot, sin } from "./math";
import { Path, type PathSample, type Vec2 } from "./spline";

export const MAIN = "main";

/** Стена. Дорога всегда справа по ходу точек. */
export interface Wall {
  id: string;
  points: Vec2[];
  closed: boolean;
}

/** Отрезок ворот поперёк дороги и направление, в котором их нужно пройти. */
export interface GateSegment {
  a: Vec2;
  b: Vec2;
  tx: number;
  ty: number;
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

/** Место с предметом и его координаты. */
export type PickupSpot = PickupDef & Vec2;

export interface PickupGroup {
  id: string;
  spots: PickupSpot[];
}

/** Что лежит на этом месте для машины, которая едет круг lap, с 1. */
export const itemAt = ({ items }: PickupDef, lap: number): ItemId => items[(Math.max(1, lap) - 1) % items.length];

export interface Track {
  def: TrackDef;
  main: Path;
  branches: TrackBranch[];
  walls: Wall[];
  /** Все отрезки стен подряд: ax, ay, bx, by. Для ракеты и прямой видимости. */
  wallSegments: Float64Array;
  gates: Gate[];
  strips: ChargeStripDef[];
  pickups: PickupGroup[];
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

function gateSegment(path: Path, s: number): GateSegment {
  const p = path.at(s);
  // Ворота немного шире дороги, чтобы их нельзя было обойти вдоль стены.
  const w = p.halfWidth + 0.5;
  return {
    a: path.offsetPoint(s, -w),
    b: path.offsetPoint(s, w),
    tx: p.tx,
    ty: p.ty,
  };
}

/** Начало или конец ветки: та же дорога, что и у главного пути. */
const joint = (p: PathSample): TrackPoint => ({
  x: p.x,
  y: p.y,
  width: p.halfWidth * 2,
  verge: p.halfWidth - p.paved,
});

export function buildTrack(def: TrackDef): Track {
  const main = new Path(def.points);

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
    );
    const mid = path.at(path.length / 2);
    const side = main.project(mid.x, mid.y).offset >= 0 ? 1 : -1;
    return { id: b.id, from: b.from, to: b.to, path, side };
  });

  // Внешние стены. На развилке край со стороны ветки проходит по самой ветке.
  const outline = (side: 1 | -1): Vec2[] => {
    const own = branches.filter((b) => b.side === side).sort((a, b) => a.from - b.from);
    const pts: Vec2[] = [];
    let s = 0;
    for (const b of own) {
      pts.push(...edge(main, s, b.from, side).slice(0, -1));
      pts.push(...edge(b.path, 0, b.path.length, side).slice(0, -1));
      s = b.to;
    }
    pts.push(...edge(main, s, main.length, side).slice(0, -1));
    return pts;
  };
  const walls: Wall[] = [
    { id: "left", points: outline(-1), closed: true },
    { id: "right", points: outline(1).reverse(), closed: true },
  ];
  for (const b of branches) {
    const pts = island(main, b);
    if (pts.length > 0) walls.push({ id: `island-${b.id}`, points: pts, closed: true });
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

  const wallSegments = Float64Array.from(
    walls.flatMap(({ points }) =>
      points.flatMap((a, i) => {
        const b = points[(i + 1) % points.length];
        return [a.x, a.y, b.x, b.y];
      }),
    ),
  );
  const pickups = def.pickups.map(({ id, spots }) => ({
    id,
    spots: spots.map((q) => ({ ...q, ...(branches.find((b) => b.id === q.path)?.path ?? main).offsetPoint(q.at, q.offset) })),
  }));

  return { def, main, branches, walls, wallSegments, gates, strips: [...def.strips], pickups };
}

/** Первая стена на отрезке from → to: доля отрезка 0–1 или null, если путь свободен. */
export function firstWall(track: Track, from: Vec2, to: Vec2): number | null {
  const w = track.wallSegments;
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
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && (first === null || t < first)) first = t;
  }
  return first;
}

export const pathOf = (track: Track, id: string): Path =>
  track.branches.find((b) => b.id === id)?.path ?? track.main;

/** Где находится точка: ближайший путь, метры по нему и общий прогресс. */
export function locate(track: Track, x: number, y: number): TrackLocation {
  const m = track.main.project(x, y);
  let best: TrackLocation = { path: MAIN, s: m.s, offset: m.offset, progress: m.s };
  let bestK = m.distance / track.main.at(m.s).halfWidth;
  for (const b of track.branches) {
    const p = b.path.project(x, y);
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
export function offPavement(track: Track, at: TrackLocation, x: number, y: number): number {
  const p = pathOf(track, at.path).at(at.s);
  if (p.halfWidth === p.paved) return -Infinity;
  let off = Math.abs(at.offset) - p.paved;
  if (off <= 0) return off;
  for (const path of [track.main, ...track.branches.map((b) => b.path)]) {
    const q = path.project(x, y);
    off = Math.min(off, q.distance - path.at(q.s).paved);
  }
  return off;
}

/**
 * Пересечение ворот за такт. Возвращает долю такта (0–1), если ворота
 * пройдены в правильном направлении, иначе null.
 */
export function crossGate(gate: Gate, from: Vec2, to: Vec2): number | null {
  for (const { a, b, tx, ty } of gate.segments) {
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
