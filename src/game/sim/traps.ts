import { COMBAT, type RearDef, trapHalfWidth } from "../content/weapons";
import { clamp } from "./car";
import { atan2, cos, hypot, sin } from "./math";
import type { Path, Vec2 } from "./spline";
import { locate, pathOf, type Track, type TrackLocation } from "./track";
import type { CarState } from "./types";

/** Масло или мина на дороге. */
export interface Trap {
  id: number;
  def: RearDef;
  /** Чья. На владельца не действует. */
  owner: string;
  x: number;
  y: number;
  /** Направление дороги под ловушкой, радианы. */
  heading: number;
  location: TrackLocation;
  /** Сколько поперёк дороги она закрывает для кузова, в каждую сторону от середины. */
  halfWidth: number;
  /** Секунды с момента сброса. */
  age: number;
  /** Кто уже заезжал в масло, по биту на машину: второй раз то же пятно на неё не действует. */
  met: number;
}

/** Не ближе этого от края дороги до середины ловушки. */
const EDGE = { oil: 1.6, mine: 0.7 };
/** Шаг, с которым ловушка ищет место рядом, метры. */
const NUDGE = 0.25;
const NUDGE_LIMIT = 6;

/** Ловушка на конкретном пути. */
interface Spot {
  s: number;
  offset: number;
  halfWidth: number;
}

/** Насколько b впереди a. */
function along(path: Path, a: number, b: number): number {
  if (!path.closed) return b - a;
  const d = path.wrap(b - a);
  return d > path.length / 2 ? d - path.length : d;
}

/** Где ловушка лежит на пути. null — она на другой дороге. У развилки дороги общие. */
function spotOn(path: Path, trap: Vec2 & { halfWidth: number }): Spot | null {
  const { s, offset, distance } = path.project(trap.x, trap.y);
  if (distance > path.at(s).halfWidth + trap.halfWidth) return null;
  return { s, offset, halfWidth: trap.halfWidth };
}

/** Самый широкий прямой проезд на отрезке from … from + length, метры. */
function widest(path: Path, from: number, spots: readonly Spot[]): number {
  const { length } = COMBAT.passage;
  let half = Infinity;
  for (let d = 0; d <= length; d += 2) half = Math.min(half, path.at(from + d).paved);
  const row = spots
    .filter((q) => {
      const d = along(path, from, q.s);
      return d >= 0 && d <= length;
    })
    .sort((a, b) => a.offset - a.halfWidth - (b.offset - b.halfWidth));
  let best = 0;
  let edge = -half;
  for (const q of row) {
    best = Math.max(best, q.offset - q.halfWidth - edge);
    edge = Math.max(edge, q.offset + q.halfWidth);
  }
  return Math.max(best, half - edge);
}

/** Сколько остаётся проехать в самом узком месте среди всех рядов ловушек, метры. */
export function narrowest(track: Track, traps: readonly (Vec2 & { halfWidth: number })[]): number {
  let least = Infinity;
  for (const path of [track.main, ...track.branches.map((b) => b.path)]) {
    const spots = traps.map((t) => spotOn(path, t)).filter((q) => q !== null);
    for (const q of spots) least = Math.min(least, widest(path, q.s, spots));
  }
  return least;
}

/**
 * Положить ловушку. Если она не оставляет проезда, она сдвигается вбок,
 * а если и это не помогает, исчезают самые старые ловушки рядом.
 * Возвращает новую ловушку и те, которые она вытеснила.
 */
export function layTrap(
  track: Track,
  traps: readonly Trap[],
  drop: { id: number; def: RearDef; owner: string; carWidth: number } & Vec2,
): { trap: Trap; removed: Trap[] } {
  const spot = locate(track, drop.x, drop.y);
  const path = pathOf(track, spot.path);
  const p = path.at(spot.s);
  const room = p.paved - EDGE[drop.def.kind];
  const wanted = clamp(spot.offset, -room, room);
  const halfWidth = trapHalfWidth(drop.def, drop.carWidth);

  // Мешать могут только ловушки, которые попадают с новой в один отрезок.
  const reach = 2 * COMBAT.passage.length + 2 * p.halfWidth;
  let others = traps.filter((t) => hypot(t.x - drop.x, t.y - drop.y) <= reach);
  const find = (): Vec2 | null => {
    for (let d = 0; d <= NUDGE_LIMIT; d += NUDGE) {
      // Сначала к ближнему краю, потом к дальнему.
      for (const side of wanted < 0 ? [-1, 1] : [1, -1]) {
        const offset = wanted + side * d;
        if (Math.abs(offset) > room) continue;
        const at = path.offsetPoint(spot.s, offset);
        if (narrowest(track, [...others, { ...at, halfWidth }]) >= COMBAT.passage.width) return at;
      }
    }
    return null;
  };

  const removed: Trap[] = [];
  let at = find();
  while (at === null && others.length > 0) {
    const oldest = others.reduce((a, b) => (b.age > a.age ? b : a));
    removed.push(oldest);
    others = others.filter((t) => t !== oldest);
    at = find();
  }

  const { x, y } = at ?? path.offsetPoint(spot.s, wanted);
  const trap: Trap = {
    id: drop.id,
    def: drop.def,
    owner: drop.owner,
    x,
    y,
    heading: atan2(p.tx, p.ty),
    location: locate(track, x, y),
    halfWidth,
    age: 0,
    met: 0,
  };
  return { trap, removed };
}

export const armed = (trap: Trap): boolean => trap.def.kind === "oil" || trap.age >= trap.def.arm;

/** Машина в зоне мины. */
export const inBlast = (trap: Trap, radius: number, car: CarState): boolean =>
  hypot(car.x - trap.x, car.y - trap.y) <= radius;

/** Хотя бы одно колесо в масле. */
export function wheelsInOil(
  trap: Trap,
  size: { width: number; length: number },
  car: CarState,
  body: { width: number; length: number },
): boolean {
  const fx = sin(car.heading);
  const fy = cos(car.heading);
  const tx = sin(trap.heading);
  const ty = cos(trap.heading);
  for (const side of [-0.42, 0.42]) {
    for (const end of [-0.31, 0.31]) {
      const dx = car.x + fy * side * body.width + fx * end * body.length - trap.x;
      const dy = car.y - fx * side * body.width + fy * end * body.length - trap.y;
      if (Math.abs(dx * tx + dy * ty) > size.length / 2) continue;
      if (Math.abs(dx * ty - dy * tx) <= size.width / 2) return true;
    }
  }
  return false;
}
