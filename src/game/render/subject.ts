import type { Racer } from "../sim/racer";
import { MAIN, pathOf, type Track } from "../sim/track";
import type { CarState } from "../sim/types";
import type { CameraSubject } from "./camera";
import { roadAt } from "./roadFollow";

/** На сколько секунд вперёд смотреть на поворот трассы. */
const TURN_LEAD_SECONDS = 0.5;

/**
 * Что нужно камере от симуляции: машина и дорога впереди. pose — где машина
 * нарисована в этом кадре: между тактами она стоит не там, где в симуляции.
 */
export function cameraSubject(
  track: Track,
  racer: Pick<Racer, "car" | "location" | "def">,
  pose: Pick<CarState, "x" | "y" | "z" | "vx" | "vy" | "heading"> = racer.car,
): CameraSubject {
  const { x, y, z, vx, vy } = pose;
  const { path: id, s: at } = racer.location;
  const path = pathOf(track, id);
  const here = path.at(at);
  const along = vx * here.tx + vy * here.ty;
  const s = at + (x - racer.car.x) * here.tx + (y - racer.car.y) * here.ty;
  let ahead = s + Math.hypot(vx, vy) * TURN_LEAD_SECONDS;
  let on = path;
  if (id !== MAIN && ahead > path.length) {
    // Ветка кончилась, дальше главный путь.
    ahead = track.branches.find((b) => b.id === id)!.to + ahead - path.length;
    on = track.main;
  }
  const p = on.at(ahead);
  const offset = (x - here.x) * here.ty - (y - here.y) * here.tx;
  return { x, y, z, vx, vy, trackHeading: Math.atan2(p.tx, p.ty), track, path: id, s, offset, along, body: { heading: pose.heading, width: racer.def.width, length: racer.def.length } };
}

/** Высота дороги через столько метров хода вперёд. */
export function levelAhead({ track, path, s, along }: CameraSubject, seconds: number): number {
  const on = roadAt(track, path, s + along * seconds);
  return on.path.ground(on.s).z;
}
