import { cos, sin } from "./math";
import type { Racer } from "./racer";
import type { Simulation } from "./sim";

/** Откуда машине грозит ракета. */
export interface Threat {
  x: number;
  y: number;
  /** Ракета уже летит. */
  flying: boolean;
  /** Это перехватчик, и он доворачивает. */
  homing: boolean;
}

/** Кто сзади готов выстрелить в машину и какие ракеты летят к ней. */
export function threatsTo(sim: Simulation, me: Racer): Threat[] {
  const out: Threat[] = [];
  if (me.ghost || me.race.finish !== null) return out;
  for (const r of sim.racers) {
    if (r.aim?.target !== me || r.fighter.denial("front") !== null) continue;
    out.push({ x: r.car.x, y: r.car.y, flying: false, homing: false });
  }
  for (const rocket of sim.arsenal.rockets) {
    if (rocket.owner === me) continue;
    // Перехватчик предупреждает цель с самого пуска, а остальным не грозит.
    if (rocket.homing) {
      if (rocket.homing === me) out.push({ x: rocket.x, y: rocket.y, flying: true, homing: true });
      continue;
    }
    const dx = me.car.x - rocket.x;
    const dy = me.car.y - rocket.y;
    const along = dx * sin(rocket.heading) + dy * cos(rocket.heading);
    const aside = Math.abs(dx * cos(rocket.heading) - dy * sin(rocket.heading));
    if (along > 0 && along < rocket.left + 5 && aside < 5) {
      out.push({ x: rocket.x, y: rocket.y, flying: true, homing: false });
    }
  }
  return out;
}
