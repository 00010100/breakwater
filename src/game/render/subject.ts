import type { Racer } from "../sim/racer";
import { MAIN, pathOf, type Track } from "../sim/track";
import type { CameraSubject } from "./camera";

/** На сколько секунд вперёд смотреть на поворот трассы. */
const TURN_LEAD_SECONDS = 0.5;

/** Что нужно камере от симуляции: машина и направление дороги впереди. */
export function cameraSubject(
  track: Track,
  racer: Pick<Racer, "car" | "location">,
  x = racer.car.x,
  y = racer.car.y,
): CameraSubject {
  const { vx, vy } = racer.car;
  const { path: id, s } = racer.location;
  const path = pathOf(track, id);
  let ahead = s + Math.hypot(vx, vy) * TURN_LEAD_SECONDS;
  let on = path;
  if (id !== MAIN && ahead > path.length) {
    // Ветка кончилась, дальше главный путь.
    ahead = track.branches.find((b) => b.id === id)!.to + ahead - path.length;
    on = track.main;
  }
  const p = on.at(ahead);
  return { x, y, vx, vy, trackHeading: Math.atan2(p.tx, p.ty) };
}
