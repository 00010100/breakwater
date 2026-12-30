import { localVelocity } from "./sim/car";
import type { Racer } from "./sim/racer";
import type { Simulation } from "./sim/sim";
import { type Commands, landed, type SimEvent, type WorldEvent } from "./sim/types";

// Замеры заезда: сколько машина тёрлась о борт, где потеряла скорость, сколько
// брони сняла и вернула. Только смотрит на симуляцию и ничего в ней не меняет,
// поэтому одинаково работает в игре, в тестах и в tools/measure.ts.

/** Разрывы контакта короче этого — одна и та же серия, секунды. */
const SERIES_GAP = 0.1;

/** Серия контакта с бортом. Скорости в м/с. */
export interface Scrape {
  /** Время гонки в начале контакта. */
  at: number;
  /** Сколько секунд машина касалась борта. */
  seconds: number;
  before: number;
  after: number;
}

/** На что ушла скорость. */
export const LOSSES = ["wall", "brake", "corner", "hit", "breach", "oil", "bump"] as const;
export type Loss = (typeof LOSSES)[number];

export interface CarReport {
  scrapes: Scrape[];
  /** Сколько м/с снято по каждой причине за всё время. */
  lost: Record<Loss, number>;
  /** Снятая с соперников, полученная и восстановленная броня. */
  dealt: number;
  taken: number;
  repaired: number;
  shots: Shots;
}

/** Выстрелы переднего модуля одной машины. Каждый кончается промахом, блоком или попаданием. */
export interface Shots {
  fired: number;
  missed: number;
  /** Ушло в щит или в защиту после пробоя. */
  blocked: number;
  hit: number;
  /** Попадания, которые пробили броню. */
  breached: number;
  /** Сколько брони они сняли на самом деле. */
  damage: number;
}

export const noShots = (): Shots => ({ fired: 0, missed: 0, blocked: 0, hit: 0, breached: 0, damage: 0 });

/** Дописать такт в счёт машины id. own — её события, world — события на трассе. */
export function countShots(shots: Shots, id: string, own: readonly SimEvent[], world: readonly WorldEvent[]): void {
  for (const e of world) {
    if (!("by" in e) || e.by !== id) continue;
    if (e.type === "launch" || e.type === "shot") shots.fired += 1;
    if (e.type === "blast" && e.cause === "rocket" && !e.hit) shots.missed += 1;
    if (e.type === "shot" && e.ends.every((end) => !end.hit)) shots.missed += 1;
  }
  for (const e of own) {
    if (e.type !== "scored" || (e.cause !== "rocket" && e.cause !== "shotgun")) continue;
    if (landed(e.result)) shots.hit += 1;
    else shots.blocked += 1;
    if (e.result === "breach") shots.breached += 1;
    shots.damage += e.damage;
  }
}

const newReport = (): CarReport => ({
  scrapes: [],
  lost: { wall: 0, brake: 0, corner: 0, hit: 0, breach: 0, oil: 0, bump: 0 },
  dealt: 0,
  taken: 0,
  repaired: 0,
  shots: noShots(),
});

export const wallSeconds = ({ scrapes }: CarReport): number => scrapes.reduce((sum, s) => sum + s.seconds, 0);

interface Watch {
  speed: number;
  armour: number;
  /** Сколько секунд прошло с последнего касания борта. */
  apart: number;
}

export class Meter {
  readonly cars: readonly CarReport[];
  private readonly sim: Simulation;
  private readonly was: Watch[];
  private tick = 0;

  constructor(sim: Simulation) {
    this.sim = sim;
    this.cars = sim.racers.map(newReport);
    this.was = sim.racers.map((r) => ({ speed: localVelocity(r.car).forward, armour: r.fighter.armour, apart: Infinity }));
    this.tick = sim.tick;
  }

  report(id: string): CarReport {
    return this.cars[this.sim.racers.findIndex((r) => r.id === id)];
  }

  /** Вызывать после каждого такта. commands — что нажимали: без них торможение не отличить от поворота. */
  watch(commands: readonly Pick<Commands, "brake">[] = []): void {
    const { sim } = this;
    const dt = (sim.tick - this.tick) / 60;
    this.tick = sim.tick;
    sim.racers.forEach((racer, i) => {
      const report = this.cars[i];
      const was = this.was[i];
      const speed = localVelocity(racer.car).forward;
      const drop = was.speed - speed;
      const cause = this.causeOf(i, commands[i]?.brake === true);
      // Возврат на трассу — не потеря скорости, а перестановка.
      if (drop > 0 && !racer.events.some((e) => e.type === "return")) report.lost[cause] += drop;
      this.touch(report, was, racer.car.touchingWall, speed, racer.race.time, dt);

      const { armour } = racer.fighter;
      countShots(report.shots, racer.id, racer.events, sim.events);
      let hurt = 0;
      for (const e of racer.events) {
        if (e.type === "scored") report.dealt += e.damage;
        if (e.type === "hurt") hurt += e.damage;
      }
      report.taken += hurt;
      report.repaired += armour - (was.armour - hurt);
      was.speed = speed;
      was.armour = armour;
    });
  }

  private causeOf(i: number, brake: boolean): Loss {
    const { car, events } = this.sim.racers[i];
    for (const e of events) {
      if (e.type === "bump") return "bump";
      if (e.type !== "hurt" || !landed(e.result)) continue;
      return e.result === "breach" ? "breach" : e.cause === "oil" ? "oil" : "hit";
    }
    return car.touchingWall ? "wall" : brake ? "brake" : "corner";
  }

  private touch({ scrapes }: CarReport, was: Watch, on: boolean, speed: number, at: number, dt: number): void {
    if (!on) {
      was.apart += dt;
      return;
    }
    if (was.apart > SERIES_GAP) scrapes.push({ at, seconds: 0, before: was.speed, after: speed });
    was.apart = 0;
    const last = scrapes[scrapes.length - 1];
    last.seconds += dt;
    last.after = speed;
  }
}

/** Поставить машине скорость вдоль носа, м/с. Для замеров и проверок: в игре так не бывает. */
export function launchAt(racer: Racer, speed: number): void {
  const { car } = racer;
  car.vx = Math.sin(car.heading) * speed;
  car.vy = Math.cos(car.heading) * speed;
  // Восстановление из снимка само переносит положение и скорость в физику.
  const same = { num: (v: number) => v, int: (v: number) => v, flag: (v: boolean) => v };
  racer.sync({ ...same, reading: true });
}
