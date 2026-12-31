import { FLOOR } from "../sim/relief";
import type { Simulation } from "../sim/sim";
import type { SimEvent } from "../sim/types";
import type { CarPose } from "./carFleet";
import { shapeOf } from "./carShapes";
import { type Particles, type SkidMarks, SPRITE } from "./particles";

/** Боковая скорость, с которой шины начинают дымить и чертить, м/с. */
const SLIDE = { from: 1.6, full: 5 };
/** Сила следа, который тянется за колёсами из масла. */
const OILY = 0.9;
/** Сдвиг выхлопных труб от середины, метры. */
const PIPE = 0.55;
/** Пламя из двух труб: клубов в секунду и цвета. Нитро зелёное, «Шаленство» янтарно-малиновое и длиннее, за дрифт голубое и короткое. */
const FLAMES = {
  nitro: { rate: 60, size: 1, core: 0xd9ffb8, edge: 0x35d42a, trail: 0xb6ff8a, end: 0x1f8f2a, glow: 0x46e03a },
  frenzy: { rate: 110, size: 1.35, core: 0xffe7a8, edge: 0xff2a4d, trail: 0xffa62b, end: 0xc21240, glow: 0xff5a2a },
  drift: { rate: 45, size: 0.8, core: 0xe8fbff, edge: 0x2fa8ff, trail: 0x9fdcff, end: 0x1d5fb8, glow: 0x4db8ff },
} as const;
/** Искры у задних колёс в заносе: цвет говорит, какой уровень уже набран. */
const DRIFT_SPARKS = [
  { rate: 14, color: 0xfff3cf, fade: 0xd9a75a },
  { rate: 34, color: 0x9fe4ff, fade: 0x2f8dff },
  { rate: 52, color: 0xffd08a, fade: 0xff6a1f },
] as const;
/** Замедление, с которого колёса чертят прямо, м/с². */
const LOCK = 11;

/** Дым из-под колёс, следы шин, искры о борт и вспышка заряда. */
export class DriveEffects {
  private readonly particles: Particles;
  private readonly skids: SkidMarks;
  private readonly sparks: (x: number, y: number, h: number, n: number, speed: number) => void;
  /** Пыль за всеми машинами: в простой графике её нет. */
  dust = true;
  private readonly speed: number[] = [];
  private readonly smoke: number[] = [];
  private readonly burn: number[] = [];
  private readonly spray: number[] = [];

  constructor(particles: Particles, skids: SkidMarks, sparks: DriveEffects["sparks"]) {
    this.particles = particles;
    this.skids = skids;
    this.sparks = sparks;
  }

  clear(): void {
    this.speed.length = 0;
    this.smoke.length = 0;
    this.burn.length = 0;
    this.spray.length = 0;
  }

  /** События машины за такт. */
  onEvents(pose: CarPose, events: readonly SimEvent[]): void {
    const { particles: p } = this;
    const { x, y } = pose;
    p.on = { ...pose.on, z: pose.z };
    for (const e of events) {
      if (e.type === "land") this.thud(pose, e.fall);
      if (e.type === "bump") this.sparks(x, y, 0.7, 7, 7);
      if (e.type === "strip") {
        p.spawn({ x, y, h: 0.1, life: 0.55, from: 2, to: 8, sprite: SPRITE.ring, color: 0x7ff0ff, fade: 0x1b9fd0, alpha: 0.95, glow: 1, flat: true, rise: 0 });
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          p.spawn({ x: x + Math.cos(a) * 1.5, y: y + Math.sin(a) * 1.5, h: 0.4, vx: pose.vx * 0.9, vy: pose.vy * 0.9, vh: 3 + p.random() * 3, life: 0.5 + p.random() * 0.3, from: 0.5, to: 0.15, sprite: SPRITE.dot, color: 0xa8f6ff, fade: 0x27d3f5, alpha: 1, glow: 1, drag: 0.6, rise: 0 });
        }
      }
      if (e.type === "return") {
        p.spawn({ x, y, h: 0.1, life: 0.6, from: 7, to: 2, sprite: SPRITE.ring, color: 0xffffff, alpha: 0.8, glow: 0.6, flat: true, rise: 0.2 });
      }
    }
  }

  /** Приземление: пыль из-под всех колёс, при жёстком ещё и искры из-под днища. */
  private thud({ x, y, vx, vy }: CarPose, fall: number): void {
    const { particles: p } = this;
    const hard = Math.min(1, fall / 7);
    for (let i = 0; i < 8 + 10 * hard; i++) {
      const a = p.random() * Math.PI * 2;
      p.spawn({ x: x + Math.cos(a) * 1.2, y: y + Math.sin(a) * 1.6, h: 0.2, vx: vx * 0.35 + Math.cos(a) * 4, vy: vy * 0.35 + Math.sin(a) * 4, vh: 0.6, life: 0.45 + p.random() * 0.35, from: 0.7, to: 2 + hard, sprite: SPRITE.smoke, color: 0xd9cbb4, fade: 0xb9aa94, alpha: 0.3 + 0.2 * hard, drag: 2.6, rise: 0.1 });
    }
    if (hard > 0.5) this.sparks(x, y, 0.15, Math.round(10 * hard), 9);
  }

  /** Пламя за машиной: у труб яркое, дальше тает. */
  private flame(i: number, dt: number, { rate, size, core, edge, trail, end, glow }: (typeof FLAMES)[keyof typeof FLAMES], { vx, vy }: CarPose, tail: number, at: (across: number, along: number) => { x: number; y: number }): void {
    const { particles: p } = this;
    let due = dt > 0 ? (this.burn[i] ?? 0) + rate * dt : 0;
    while (due >= 1) {
      due -= 1;
      const pipe = at(p.random() < 0.5 ? -PIPE : PIPE, tail - 0.2 - p.random() * 0.5);
      p.spawn({ ...pipe, h: 0.55, vx: vx * 0.72, vy: vy * 0.72, life: 0.16 + p.random() * 0.14, from: 0.85 * size, to: 0.25, sprite: SPRITE.dot, color: core, fade: edge, alpha: 1, glow: 1, rise: 0 });
      // За пламенем остаётся след: его видно и с другого конца прямой.
      if (p.random() < 0.6) p.spawn({ ...pipe, h: 0.5, vx: vx * 0.12, vy: vy * 0.12, vh: 0.4, life: 0.55 + p.random() * 0.25, from: 0.7 * size, to: 1.5 * size, sprite: SPRITE.smoke, color: trail, fade: end, alpha: 0.6, glow: 0.8, rise: 0 });
      if (p.random() < 0.4) p.spawn({ ...pipe, h: 0.12, vx: vx * 0.3, vy: vy * 0.3, life: 0.4, from: 1.4, to: 2.6, sprite: SPRITE.dot, color: glow, alpha: 0.32, glow: 1, flat: true, rise: 0, extra: true });
    }
    this.burn[i] = due;
  }

  /** Каждый кадр по нарисованным машинам. */
  update(sim: Simulation, poses: readonly CarPose[], dt: number): void {
    const { particles: p, skids } = this;
    skids.tick(dt);
    if (dt <= 0) return;
    poses.forEach((c, i) => {
      const { car, location, dirt, def, fighter, race, drift: skid } = sim.racers[i];
      const { wheel: tyre } = shapeOf(def.id);
      p.on = { ...c.on, z: c.z };
      const s = Math.sin(c.heading);
      const k = Math.cos(c.heading);
      const forward = c.vx * s + c.vy * k;
      const side = c.vx * k - c.vy * s;
      const slowing = ((this.speed[i] ?? forward) - forward) / dt;
      this.speed[i] = forward;
      const slide = Math.min(1, Math.max(0, (Math.abs(side) - SLIDE.from) / (SLIDE.full - SLIDE.from)));
      const locked = slowing > LOCK && forward > 6 && sim.countdown === 0 ? 0.55 : 0;
      const force = c.ghost || c.air > 0 ? 0 : Math.max(slide, locked);
      const wheel = (across: number, along: number) => ({ x: c.x + k * across + s * along, y: c.y - s * across + k * along });
      for (const q of [-1, 1]) {
        const at = wheel(q * tyre.x, -tyre.z);
        // На грунте чёрных следов нет, там пыль.
        const trace = fighter.slide > 0 && forward > 2 ? Math.max(force, OILY) : force;
        skids.mark(i * 2 + (q > 0 ? 1 : 0), at.x, at.y, dirt > 0.4 || c.air > 0 ? 0 : trace, { ...c.on, z: c.on.z + (at.x - c.x) * c.on.gx + (at.y - c.y) * c.on.gy });
      }

      // Дым копится по времени: при любой частоте кадров его одинаково.
      const dusty = c.air === 0 && dirt > 0.15 && forward > 5 && !c.ghost ? dirt : 0;
      const rate = dusty > 0 ? 14 + dusty * 22 : force > 0.05 ? 16 + force * 26 : this.dust && c.air === 0 && forward > 9 && !c.ghost ? 9 : 0;
      let due = (this.smoke[i] ?? 0) + rate * dt;
      while (due >= 1) {
        due -= 1;
        const at = wheel(p.random() < 0.5 ? -tyre.x : tyre.x, -tyre.z - 0.35);
        const drift = { vx: c.vx * 0.22 + (p.random() - 0.5) * 1.4, vy: c.vy * 0.22 + (p.random() - 0.5) * 1.4 };
        if (dusty > 0) p.spawn({ ...at, h: 0.3, ...drift, vh: 1, life: 0.8 + p.random() * 0.7, from: 0.8, to: 3 + dusty * 1.4, sprite: SPRITE.smoke, color: 0xe2bf86, fade: 0xd9c4a0, alpha: 0.26 + dusty * 0.3, drag: 1.8, rise: 0.12 });
        else if (force > 0.05) p.spawn({ ...at, h: 0.25, ...drift, vh: 0.7, life: 0.7 + p.random() * 0.5, from: 0.7, to: 2.3 + force, sprite: SPRITE.smoke, color: 0xe6e0d8, fade: 0xc7c0b6, alpha: 0.24 + force * 0.26, drag: 2.4, rise: 0.15 });
        else p.spawn({ ...at, h: 0.2, ...drift, vh: 0.4, life: 0.45 + p.random() * 0.25, from: 0.45, to: 1.4, sprite: SPRITE.smoke, color: 0xcfc4b4, alpha: 0.2, drag: 2, rise: 0.2 });
      }
      this.smoke[i] = due;

      const { rate: hot, color, fade } = DRIFT_SPARKS[skid.level];
      let flying = skid.sliding ? (this.spray[i] ?? 0) + hot * dt : 0;
      while (flying >= 1) {
        flying -= 1;
        const at = wheel(p.random() < 0.5 ? -tyre.x : tyre.x, -tyre.z - 0.2);
        p.spawn({ ...at, h: 0.15, vx: c.vx * 0.55 + (p.random() - 0.5) * 5, vy: c.vy * 0.55 + (p.random() - 0.5) * 5, vh: 2 + p.random() * 3, life: 0.26 + p.random() * 0.22, from: 0.55, to: 0.14, sprite: SPRITE.dot, color, fade, alpha: 1, glow: 1, drag: 0.8, rise: 0 });
      }
      this.spray[i] = flying;

      const flame = fighter.frenzy > 0 ? FLAMES.frenzy : fighter.nitro > 0 ? FLAMES.nitro : skid.running > 0 ? FLAMES.drift : null;
      this.flame(i, flame && race.finish === null ? dt : 0, flame ?? FLAMES.nitro, c, -def.length / 2, wheel);

      // Борт с той стороны, куда машина сдвинута от середины дороги.
      if (car.touchingWall && forward > 5 && p.random() < dt * 40) {
        const edge = def.width / 2 + 0.03;
        const at = wheel(location.offset > 0 ? edge : -edge, (p.random() - 0.5) * 3);
        this.sparks(at.x, at.y, 0.6, 2, 5);
      }
    });
    p.on = FLOOR;
  }
}
