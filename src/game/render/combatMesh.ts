import * as THREE from "three";
import { TRAPS } from "../content/weapons";
import type { Racer } from "../sim/racer";
import type { Simulation } from "../sim/sim";
import { threatsTo } from "../sim/threats";
import { armed } from "../sim/traps";
import type { WorldEvent } from "../sim/types";
import { Batch, brackets, oilPatch, painted, ring, wedge } from "./effects";

const COLORS = {
  danger: 0xff3b24,
  dangerDim: 0x9c2a1c,
  own: 0xe9ecef,
  target: 0xffb020,
  targetIdle: 0x9aa3ad,
  smoke: 0xc9ced4,
  soot: 0x3a3d42,
  fire: [0xffffff, 0xffe27a, 0xff9a2e, 0xd6421f, 0x4a4e55],
};

/** Предел частиц: дым, искры и огонь вместе. */
const MAX_PUFFS = 90;
const ROCKET_HEIGHT = 1.4;
/** Как далеко от середины машины стоит клин предупреждения. */
const WEDGE_FROM = 3.4;

interface Puff {
  x: number;
  y: number;
  h: number;
  vx: number;
  vy: number;
  vh: number;
  age: number;
  life: number;
  size: number;
  /** Дым растёт, огонь сжимается. */
  grow: number;
  hex: number | null;
}

interface Wave {
  x: number;
  y: number;
  age: number;
  life: number;
  radius: number;
}

/** Всё оружие на трассе: ракеты, ловушки, взрывы, прицел и предупреждение. */
export class CombatMesh {
  readonly group = new THREE.Group();
  private readonly rockets: Batch;
  private readonly oil: Batch;
  private readonly mines: Batch;
  private readonly rings: Batch;
  private readonly waves: Batch;
  private readonly puffs: Batch;
  private readonly wedges: Batch;
  private readonly marker: Batch;
  private readonly batches: readonly Batch[];
  private smoke: Puff[] = [];
  private blasts: Wave[] = [];
  private clock = 0;
  private trail = 0;

  constructor(car: { width: number; length: number }) {
    const lit = new THREE.MeshLambertMaterial({ vertexColors: true });
    const plain = new THREE.MeshBasicMaterial();
    const overlay = new THREE.MeshBasicMaterial({ depthTest: false, transparent: true });
    const glass = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.75, depthWrite: false });

    const body = new THREE.CylinderGeometry(0.2, 0.2, 1.1, 8).rotateX(-Math.PI / 2);
    const nose = new THREE.ConeGeometry(0.22, 0.5, 8).rotateX(-Math.PI / 2).translate(0, 0, -0.8);
    const fins = new THREE.BoxGeometry(0.8, 0.06, 0.35).translate(0, 0, 0.45);
    const fin = new THREE.BoxGeometry(0.06, 0.8, 0.35).translate(0, 0, 0.45);
    const flame = new THREE.ConeGeometry(0.2, 0.9, 6).rotateX(Math.PI / 2).translate(0, 0, 1);
    this.rockets = new Batch(
      painted([
        [body, 0xe9ecef],
        [nose, 0xe0452b],
        [fins, 0xe0452b],
        [fin, 0xe0452b],
        [flame, 0xffd34d],
      ]),
      lit,
      8,
    );
    this.oil = new Batch(
      oilPatch(TRAPS.oil.width, TRAPS.oil.length),
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      16,
    );
    this.mines = new Batch(
      painted([
        [new THREE.CylinderGeometry(0.55, 0.7, 0.3, 10).translate(0, 0.15, 0), 0x2a2d33],
        [new THREE.CylinderGeometry(0.22, 0.28, 0.2, 8).translate(0, 0.4, 0), 0xff5a36],
      ]),
      lit,
      16,
    );
    this.rings = new Batch(ring(0.86), plain, 16);
    this.waves = new Batch(ring(0.7), glass, 8);
    this.puffs = new Batch(new THREE.IcosahedronGeometry(1, 0), plain, MAX_PUFFS);
    this.wedges = new Batch(wedge(), overlay, 6);
    // Уголки лежат на дороге: соседние машины их закрывают, а не наоборот.
    this.marker = new Batch(brackets(car.width + 1.6, car.length + 1.6), plain, 1);
    this.wedges.mesh.renderOrder = 2;
    this.batches = [
      this.oil,
      this.rings,
      this.mines,
      this.rockets,
      this.puffs,
      this.waves,
      this.marker,
      this.wedges,
    ];
    this.group.add(...this.batches.map((b) => b.mesh));
  }

  /** Новый заезд: на экране ничего не остаётся от прошлого. */
  clear(): void {
    this.smoke = [];
    this.blasts = [];
  }

  onEvents(events: readonly WorldEvent[]): void {
    for (const e of events) {
      if (e.type === "launch") this.burst(e.x, e.y, 5, 2.5, 0.45, 0.35, COLORS.smoke);
      if (e.type !== "blast") continue;
      const big = e.cause === "mine" || e.hit;
      this.burst(e.x, e.y, big ? 12 : 6, big ? 7 : 4, 0.5, big ? 0.9 : 0.55, null);
      this.burst(e.x, e.y, big ? 6 : 3, 2.5, 0.8, 0.6, COLORS.soot);
      const radius = e.cause === "mine" ? TRAPS.mine.radius : big ? 2.4 : 1.4;
      if (this.blasts.length < 8) this.blasts.push({ x: e.x, y: e.y, age: 0, life: 0.35, radius });
    }
  }

  private puff(p: Puff): void {
    if (this.smoke.length >= MAX_PUFFS) this.smoke.shift();
    this.smoke.push(p);
  }

  /** Горсть частиц во все стороны. Направления разложены ровно, без случайности. */
  private burst(x: number, y: number, n: number, speed: number, life: number, size: number, hex: number | null): void {
    for (let i = 0; i < n; i++) {
      const a = i * 2.39996;
      const v = speed * (0.5 + ((i * 7) % 10) / 20);
      this.puff({
        x,
        y,
        h: 0.8,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        vh: 1 + (i % 3) * 1.4,
        age: 0,
        life: life * (0.7 + (i % 4) * 0.12),
        size,
        grow: hex === null ? -0.6 : 0.6,
        hex,
      });
    }
  }

  /** cars — где машины нарисованы в этом кадре. */
  update(
    sim: Simulation,
    player: Racer,
    cars: readonly { x: number; y: number; heading: number }[],
    alpha: number,
    frameSeconds: number,
  ): void {
    this.clock += frameSeconds;
    for (const b of this.batches) b.begin();
    this.drawTraps(sim, player);
    this.drawRockets(sim, alpha, frameSeconds);
    this.drawBreaches(sim, cars, frameSeconds);
    this.drawPuffs(frameSeconds);
    this.drawAim(sim, player, cars);
    this.drawThreats(sim, player, cars);
    for (const b of this.batches) b.end();
  }

  private drawTraps(sim: Simulation, player: Racer): void {
    for (const t of sim.arsenal.traps) {
      const left = t.def.life - t.age;
      // Появляется быстро, перед исчезновением сжимается.
      const k = Math.min(1, 0.3 + t.age * 5, left * 2);
      if (t.def.kind === "oil") {
        this.oil.add(t.x, t.y, 0.06, t.heading, k, 1, k, 0xffffff);
        continue;
      }
      const mine = t.owner === player.id;
      const live = armed(t);
      const beat = 0.5 + 0.5 * Math.sin(this.clock * 9 + t.id);
      this.mines.add(t.x, t.y, 0.02, t.heading, k, 1, k, 0xffffff);
      const r = t.halfWidth * (live ? 0.94 + 0.06 * beat : Math.min(1, t.age / t.def.arm) * 0.9);
      const hex = mine ? COLORS.own : live && beat > 0.35 ? COLORS.danger : COLORS.dangerDim;
      this.rings.add(t.x, t.y, 0.07, 0, r * k, 1, r * k, hex);
      // Второе кольцо внутри отличает чужую мину и по форме.
      if (!mine && live) this.rings.add(t.x, t.y, 0.07, 0, r * k * 0.6, 1, r * k * 0.6, hex);
    }
  }

  private drawRockets(sim: Simulation, alpha: number, frameSeconds: number): void {
    this.trail += frameSeconds;
    const drop = this.trail > 0.025;
    if (drop) this.trail = 0;
    for (const r of sim.arsenal.rockets) {
      const x = r.px + (r.x - r.px) * alpha;
      const y = r.py + (r.y - r.py) * alpha;
      const flicker = 1 + 0.25 * Math.sin(this.clock * 70 + r.id);
      this.rockets.add(x, y, ROCKET_HEIGHT, r.heading, 1.25, 1.25, 1.25 * flicker, 0xffffff);
      if (!drop) continue;
      this.puff({
        x: x - Math.sin(r.heading) * 1.4,
        y: y - Math.cos(r.heading) * 1.4,
        h: ROCKET_HEIGHT,
        vx: 0,
        vy: 0,
        vh: 0.5,
        age: 0,
        life: 0.55,
        size: 0.32,
        grow: 0.9,
        hex: COLORS.smoke,
      });
    }
  }

  /** За пробитой машиной тянется чёрный дым. */
  private drawBreaches(sim: Simulation, cars: readonly { x: number; y: number }[], frameSeconds: number): void {
    sim.racers.forEach((r, i) => {
      if (r.fighter.breach === 0 || Math.floor(this.clock * 14) === Math.floor((this.clock - frameSeconds) * 14)) return;
      this.puff({
        x: cars[i].x,
        y: cars[i].y,
        h: 1.6,
        vx: r.car.vx * 0.3,
        vy: r.car.vy * 0.3,
        vh: 2,
        age: 0,
        life: 0.8,
        size: 0.45,
        grow: 1,
        hex: COLORS.soot,
      });
    });
  }

  private drawPuffs(frameSeconds: number): void {
    const { fire } = COLORS;
    for (const p of this.smoke) {
      p.age += frameSeconds;
      const t = p.age / p.life;
      if (t >= 1) continue;
      p.x += p.vx * frameSeconds;
      p.y += p.vy * frameSeconds;
      p.h = Math.max(0.3, p.h + p.vh * frameSeconds);
      const slow = Math.exp(-3 * frameSeconds);
      p.vx *= slow;
      p.vy *= slow;
      // Непрозрачные частицы: к концу просто сходят на нет.
      const s = p.size * (1 + p.grow * t) * Math.min(1, (1 - t) * 2.5);
      const hex = p.hex ?? fire[Math.min(fire.length - 1, Math.floor(t * fire.length))];
      this.puffs.add(p.x, p.y, p.h, p.age * 3, s, s, s, hex);
    }
    this.smoke = this.smoke.filter((p) => p.age < p.life);

    for (const b of this.blasts) {
      b.age += frameSeconds;
      const t = Math.min(1, b.age / b.life);
      const r = b.radius * (0.3 + 0.7 * Math.sqrt(t));
      if (t < 1) this.waves.add(b.x, b.y, 0.09, 0, r, 1, r, t < 0.5 ? 0xffe27a : 0xff9a2e);
    }
    this.blasts = this.blasts.filter((b) => b.age < b.life);
  }

  /** Уголки вокруг цели: только при прямой видимости, ярче, когда ракета готова. */
  private drawAim(
    sim: Simulation,
    player: Racer,
    cars: readonly { x: number; y: number; heading: number }[],
  ): void {
    if (!player.aim) return;
    const { x, y, heading } = cars[sim.racers.indexOf(player.aim.target)];
    const ready = player.fighter.denial("front") === null;
    const k = ready ? 1 + 0.05 * Math.sin(this.clock * 12) : 1;
    this.marker.add(x, y, 0.1, heading, k, 1, k, ready ? COLORS.target : COLORS.targetIdle);
  }

  private drawThreats(
    sim: Simulation,
    player: Racer,
    cars: readonly { x: number; y: number }[],
  ): void {
    const me = cars[sim.racers.indexOf(player)];
    for (const t of threatsTo(sim, player)) {
      const heading = Math.atan2(t.x - me.x, t.y - me.y);
      const beat = 0.5 + 0.5 * Math.sin(this.clock * (t.flying ? 40 : 14));
      const k = (t.flying ? 2.6 : 2) + 0.35 * beat;
      this.wedges.add(
        me.x + Math.sin(heading) * WEDGE_FROM,
        me.y + Math.cos(heading) * WEDGE_FROM,
        0.12,
        heading,
        k,
        1,
        k,
        t.flying && beat > 0.6 ? 0xffb3a6 : COLORS.danger,
      );
    }
  }
}
