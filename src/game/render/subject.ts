import type { Simulation } from "../sim/sim";
import { MAIN, pathOf } from "../sim/track";
import type { CameraSubject } from "./camera";

/** На сколько секунд вперёд смотреть на поворот трассы. */
const TURN_LEAD_SECONDS = 0.5;

/** Что нужно камере от симуляции: машина и направление дороги впереди. */
export function cameraSubject(sim: Simulation, x = sim.car.x, y = sim.car.y): CameraSubject {
  const { vx, vy } = sim.car;
  const { path: id, s } = sim.location;
  const path = pathOf(sim.track, id);
  let ahead = s + Math.hypot(vx, vy) * TURN_LEAD_SECONDS;
  let on = path;
  if (id !== MAIN && ahead > path.length) {
    // Ветка кончилась, дальше главный путь.
    ahead = sim.track.branches.find((b) => b.id === id)!.to + ahead - path.length;
    on = sim.track.main;
  }
  const p = on.at(ahead);
  return { x, y, vx, vy, trackHeading: Math.atan2(p.tx, p.ty) };
}
