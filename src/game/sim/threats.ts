import { cos, hypot, sin } from "./math";
import type { Racer } from "./racer";
import type { Rocket } from "./arsenal";
import type { Simulation } from "./sim";
import { REACH } from "./relief";
import { sees, type Track } from "./track";

/** Откуда машине грозит ракета. */
export interface Threat {
  /** Номер ракеты. null — в машину пока только целятся. */
  id: number | null;
  x: number;
  y: number;
  /** Ракета уже летит. */
  flying: boolean;
  /** Это перехватчик, и он доворачивает. */
  homing: boolean;
  /** Через сколько секунд попадёт, если никто не свернёт. null — ещё не выпущена. */
  eta: number | null;
}

/** О прицеле с дистанции больше этой не предупреждаем: ракета оттуда летит дольше полутора секунд. */
const AIM_NEAR = 90;
/** Запас к ширине кузова, при котором ракета ещё считается летящей в машину, метры. */
const NEAR_MISS = 1;

/** Ракеты, которые попадут в машину, если обе поедут как сейчас. Ближайшая по времени первая. */
export function incoming(track: Track, rockets: readonly Rocket[], me: Racer): Threat[] {
  const out: Threat[] = [];
  if (!me.solid) return out;
  const { car, def } = me;
  for (const rocket of rockets) {
    if (rocket.owner === me) continue;
    const { x, y } = rocket;
    const [dx, dy] = [car.x - x, car.y - y];
    const { speed } = rocket.def;
    if (rocket.homing) {
      if (rocket.homing !== me) continue;
      const gap = hypot(dx, dy);
      const away = (car.vx * dx + car.vy * dy) / Math.max(1, gap);
      out.push({ id: rocket.id, x, y, flying: true, homing: true, eta: Math.max(0, gap - def.length / 2) / Math.max(5, speed - away) });
      continue;
    }
    // Полёт относительно машины: где и когда ракета пройдёт ближе всего.
    const rx = sin(rocket.heading) * speed - car.vx;
    const ry = cos(rocket.heading) * speed - car.vy;
    const run = rx * rx + ry * ry;
    const t = (dx * rx + dy * ry) / run;
    if (t <= 0 || t > Math.min(rocket.life, rocket.left / speed)) continue;
    if (hypot(dx - rx * t, dy - ry * t) > def.width / 2 + rocket.def.radius + NEAR_MISS) continue;
    const meet = { x: car.x + car.vx * t, y: car.y + car.vy * t, z: car.z + car.vz * t };
    // Ракета пройдёт выше машины: по мосту над ней или через гребень.
    if (rocket.z + rocket.climb * speed * t - meet.z > REACH.shot[1] + NEAR_MISS) continue;
    if (!sees(track, rocket, meet)) continue;
    out.push({ id: rocket.id, x, y, flying: true, homing: false, eta: Math.max(0, t - def.length / 2 / Math.sqrt(run)) });
  }
  return out.sort((a, b) => a.eta! - b.eta!);
}

/** Кто готов выстрелить в машину и какие ракеты летят к ней. */
export function threatsTo(sim: Simulation, me: Racer): Threat[] {
  const out = incoming(sim.track, sim.arsenal.rockets, me);
  if (!me.solid) return out;
  for (const r of sim.racers) {
    if (r.aim?.target !== me || r.aim.distance > AIM_NEAR || r.fighter.denial("front") !== null) continue;
    out.push({ id: null, x: r.car.x, y: r.car.y, flying: false, homing: false, eta: null });
  }
  return out;
}
