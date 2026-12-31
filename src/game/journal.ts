import type { Racer } from "./sim/racer";
import type { Simulation } from "./sim/sim";

const kmh = (r: Racer): number => Math.round(Math.hypot(r.car.vx, r.car.vy) * 3.6);
const round = (v: number, digits = 2): number => Number(v.toFixed(digits));

/** Строка журнала: что случилось, на каком такте и подробности. */
export interface Note {
  tick: number;
  what: "pickup" | "trap" | "hit" | "emp" | "wave" | "cup";
  [key: string]: unknown;
}

/** Просвет от заднего бампера машины до переднего бампера ближайшей за ней, метры. */
function chaserGap(sim: Simulation, me: Racer): { by: string; gap: number } | null {
  const { car, def } = me;
  const [fx, fy] = [Math.sin(car.heading), Math.cos(car.heading)];
  let best: { by: string; gap: number } | null = null;
  for (const r of sim.racers) {
    if (r === me || !r.solid) continue;
    const [dx, dy] = [car.x - r.car.x, car.y - r.car.y];
    const gap = dx * fx + dy * fy - (def.length + r.def.length) / 2;
    if (gap < -1 || Math.abs(dx * fy - dy * fx) > (def.width + r.def.width) / 2) continue;
    if (!best || gap < best.gap) best = { by: r.id, gap: round(gap) };
  }
  return best;
}

/**
 * Журнал боя для отладки и замеров: подборы с причиной замены, ловушки с
 * просветом при сбросе и скоростью через секунду, ЭМИ и волны. На гонку не влияет.
 */
export class Journal {
  readonly notes: Note[] = [];
  /** Кому пишем каждую новую строку. */
  private readonly say: (note: Note) => void;
  private readonly watched: { at: number; racer: Racer; note: Note }[] = [];

  constructor(say: (note: Note) => void = () => undefined) {
    this.say = say;
  }

  private add(note: Note): Note {
    this.notes.push(note);
    this.say(note);
    return note;
  }

  /** Событие не из заезда: кубок сохранён, открыт, досмотрен. */
  mark(what: "cup", details: Record<string, unknown>): void {
    this.add({ tick: -1, what, ...details });
  }

  /** После каждого такта. */
  step(sim: Simulation): void {
    const { tick } = sim;
    for (const e of sim.events) {
      if (e.type !== "drop") continue;
      const me = sim.racers.find((r) => r.id === e.by)!;
      const behind = chaserGap(sim, me);
      this.add({ tick, what: "trap", by: e.by, kind: e.trap, speed: kmh(me), steer: round(me.car.steer), chaser: behind?.by ?? null, gap: behind?.gap ?? null });
    }
    for (const r of sim.racers) {
      for (const e of r.events) {
        if (e.type === "pickup") {
          const { rolled, item, why, how, row, chances, place, gap } = e;
          this.add({ tick, what: "pickup", by: r.id, how, row, place, gap: gap === null ? null : round(gap), chances, rolled, item, why });
        } else if (e.type === "discharged") this.add({ tick, what: "emp", by: r.id, hits: e.hits, blocked: e.of - e.hits });
        else if (e.type === "swatted") this.add({ tick, what: "wave", by: r.id, rocket: e.from });
        else if (e.type === "hurt" && (e.cause === "oil" || e.cause === "mine" || e.cause === "impulse")) {
          const { lateral, along } = this.motion(r);
          const note: Note = { tick, what: e.cause === "impulse" ? "wave" : "hit", to: r.id, by: e.by, cause: e.cause, result: e.result, slowed: round(e.slowed), after: kmh(r), angle: round((Math.atan2(lateral, along) * 180) / Math.PI, 1) };
          this.add(note);
          this.watched.push({ at: tick + 60, racer: r, note });
        }
      }
    }
    while (this.watched.length > 0 && this.watched[0].at <= tick) {
      const { racer, note } = this.watched.shift()!;
      note.second = kmh(racer);
    }
  }

  private motion({ car }: Racer): { lateral: number; along: number } {
    const [s, c] = [Math.sin(car.heading), Math.cos(car.heading)];
    return { lateral: car.vx * c - car.vy * s, along: car.vx * s + car.vy * c };
  }
}
