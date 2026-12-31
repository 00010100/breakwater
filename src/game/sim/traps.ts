import { COMBAT, type OilDef, type RearDef, trapHalfWidth } from "../content/weapons";
import { clamp, localVelocity } from "./car";
import type { Hull, Patch } from "./contact";
import { atan2, cos, hypot, sin } from "./math";
import type { Vec3 } from "./relief";
import type { Path } from "./spline";
import { firstWall, groundAt, locate, pathOf, type Track, type TrackLocation } from "./track";

/** Масло или мина на дороге. */
export interface Trap {
  id: number;
  def: RearDef;
  /** Чья. На владельца не действует. */
  owner: string;
  x: number;
  y: number;
  z: number;
  /** Куда ехала машина, которая её оставила, радианы: вдоль этого вытянуто пятно. */
  heading: number;
  location: TrackLocation;
  /** Сколько поперёк дороги она закрывает для кузова, в каждую сторону от середины. */
  halfWidth: number;
  /** Секунды с момента сброса. Лежит ловушка до конца гонки. */
  age: number;
}

/** Направление ловушки в снимке: одна доля из 65536 полного круга. */
const TURN_STEP = (2 * Math.PI) / 65536;
/** Направление, которое снимок передаёт без потерь. */
const tidy = (heading: number): number => turnOf(heading) * TURN_STEP;
export const turnOf = (heading: number): number => ((Math.round(heading / TURN_STEP) % 65536) + 65536) % 65536;
export const headingOf = (turn: number): number => turn * TURN_STEP;

/** Собрать ловушку в точке. Без heading она лежит вдоль дороги. */
export function trapAt(
  track: Track,
  { id, def, owner, heading, age = 0, ...at }: Pick<Trap, "id" | "def" | "owner" | "x" | "y"> & { z?: number; heading?: number; age?: number },
): Trap {
  // Координаты сразу такие, какими их передаёт снимок.
  const [x, y] = [Math.fround(at.x), Math.fround(at.y)];
  const location = locate(track, x, y, at.z);
  const z = track.relief ? Math.fround(groundAt(track, location).z) : 0;
  const p = pathOf(track, location.path).at(location.s);
  const road = atan2(p.tx, p.ty);
  const along = tidy(heading ?? road);
  // Пятно, которое лежит наискось, закрывает больше дороги.
  const skew = along - road;
  const halfWidth = def.kind === "oil" ? Math.abs(cos(skew)) * trapHalfWidth(def) + (Math.abs(sin(skew)) * def.length) / 2 : trapHalfWidth(def);
  return { id, def, owner, x, y, z, heading: along, location, halfWidth, age };
}

/** Пятно масла на дороге. */
export const patchOf = ({ x, y, heading }: Pick<Trap, "x" | "y" | "heading">, { width, length }: OilDef): Patch => ({ x, y, heading, width, length });

/** Половина мины, которая не должна уйти в стену, метры. */
const MINE_HALF = 0.35;
/** Дальше этого ловушку от стены не отодвигают: ей здесь не место, метры. */
const TUCK = 1.6;
/** След продолжают назад по дуге, если машина едет вперёд быстрее этого, м/с. */
const ROLLING = 5;
/** Насколько след может уходить вбок от кормы и как круто изгибаться, радианы и 1/м. */
const TRAIL = { skew: (35 * Math.PI) / 180, bend: 1 / 12 };

/** Где и как ляжет ловушка. */
export interface Pose extends Vec3 {
  heading: number;
}

/**
 * Место ловушки за задним бампером. Мина ложится прямо за ним, а масло тянется
 * назад по дуге, по которой сейчас едет корма. straight — просто прямо за кормой.
 */
export function behind({ car, def: body }: Pick<Hull, "car" | "def">, def: RearDef, straight = false): Pose {
  const half = body.length / 2;
  const tail = { x: car.x - sin(car.heading) * half, y: car.y - cos(car.heading) * half };
  const { forward, lateral } = localVelocity(car);
  let out = car.heading;
  let bend = 0;
  if (!straight && def.kind === "oil" && forward > ROLLING) {
    out += clamp(atan2(lateral - car.yawRate * half, forward), -TRAIL.skew, TRAIL.skew);
    bend = clamp(car.yawRate / forward, -TRAIL.bend, TRAIL.bend);
  }
  const back = def.kind === "oil" ? def.behind + def.length / 2 : def.behind;
  // Хорда дуги длиной back: посередине она смотрит на половину её поворота.
  const chord = out - (bend * back) / 2;
  return { x: tail.x - sin(chord) * back, y: tail.y - cos(chord) * back, z: car.z, heading: out - bend * back };
}

/** Отодвинуть ловушку от борта вбок, чтобы её края в него не уходили. null — здесь она не помещается. */
function tuck(track: Track, def: RearDef, from: Vec3, pose: Pose): Pose | null {
  if (firstWall(track, from, pose) !== null) return null;
  const [w, l] = def.kind === "oil" ? [def.width / 2, def.length / 2] : [MINE_HALF, MINE_HALF];
  const [fx, fy] = [sin(pose.heading), cos(pose.heading)];
  let aside = 0;
  for (let i = 0; i < 10; i++) {
    const at = { x: pose.x + fy * aside, y: pose.y - fx * aside, z: pose.z };
    let deep = 0;
    for (const x of [-w, w]) {
      for (const y of [-l, l]) {
        const t = firstWall(track, at, { x: at.x + fy * x + fx * y, y: at.y - fx * x + fy * y, z: pose.z });
        if (t !== null && (1 - t) * w > Math.abs(deep)) deep = -Math.sign(x) * ((1 - t) * w + 0.02);
      }
    }
    if (deep === 0) return { ...pose, ...at };
    aside += deep;
    if (Math.abs(aside) > TUCK) return null;
  }
  return null;
}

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
function spotOn(path: Path, trap: Vec3 & { halfWidth: number }): Spot | null {
  const { s, offset, distance } = path.project(trap.x, trap.y, trap.z);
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
export function narrowest(track: Track, traps: readonly (Vec3 & { halfWidth: number })[]): number {
  let least = Infinity;
  for (const path of [track.main, ...track.branches.map((b) => b.path)]) {
    const spots = traps.map((t) => spotOn(path, t)).filter((q) => q !== null);
    for (const q of spots) least = Math.min(least, widest(path, q.s, spots));
  }
  return least;
}

/** Почему ловушки здесь не будет: место под запретом или за ней не проехать. */
type Refusal = "room";

/**
 * Положить ловушку ровно за бампером. От стены она отодвигается, а искать ей
 * другое место нельзя: она должна лежать там, где только что была корма. Если
 * нужного проезда не останется или место под запретом, ловушки нет.
 */
export function layTrap(
  track: Track,
  traps: readonly Trap[],
  racer: Pick<Hull, "car" | "def">,
  drop: Pick<Trap, "id" | "def" | "owner">,
  banned: (at: Vec3) => boolean = () => false,
): Trap | Refusal {
  const { car } = racer;
  // Дуга за кормой упёрлась в стену — тогда прямо за бампером.
  const pose = tuck(track, drop.def, car, behind(racer, drop.def)) ?? tuck(track, drop.def, car, behind(racer, drop.def, true));
  if (!pose || banned(pose)) return "room";
  const trap = trapAt(track, { ...drop, ...pose });
  // Мешать могут только ловушки, которые попадают с новой в один отрезок.
  const reach = 2 * COMBAT.passage.length + 2 * pathOf(track, trap.location.path).at(trap.location.s).halfWidth;
  const others = traps.filter((t) => hypot(t.x - trap.x, t.y - trap.y) <= reach);
  return narrowest(track, [...others, trap]) >= COMBAT.passage.width ? trap : "room";
}
