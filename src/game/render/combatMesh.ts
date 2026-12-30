import * as THREE from "three";
import { SHERSHEN } from "../content/cars";
import { ITEMS } from "../content/items";
import { TRAPS } from "../content/weapons";
import type { Racer } from "../sim/racer";
import type { Simulation } from "../sim/sim";
import { threatsTo } from "../sim/threats";
import { locate, pathOf, type Track } from "../sim/track";
import { armed } from "../sim/traps";
import type { WorldEvent } from "../sim/types";
import { Batch, brackets, painted, ring, wedge } from "./effects";
import { ITEM_TINT } from "./itemArt";
import { Litter } from "./litter";
import { type Particles, SPRITE } from "./particles";
import { oilTexture } from "./textures";

const COLORS = {
  danger: 0xff3b24,
  dangerDim: 0x9c2a1c,
  own: 0xe9ecef,
  target: 0xffb020,
  targetIdle: 0x9aa3ad,
  smoke: 0xd8d4cc,
  soot: 0x2b2a2c,
  fire: 0xffb43a,
  ember: 0xe2430f,
  flash: 0xfff1c0,
};

const ROCKET_HEIGHT = 1.5;
/** Ловушки дальше этого от игрока не рисуем: они остаются в симуляции, метры. */
const TRAPS_SEEN = 170;
/** Сколько ловушек одного вида помещается в кадр. */
const TRAP_LIMIT = 64;
/** За столько секунд до попадания предупреждение начинает мигать. */
const SOON = 0.8;
/** Клин предупреждения: метры от середины машины, высота и размер. */
const WEDGE = { from: 3.4, height: 0.12, size: 1 };
/** Уголки, которые стоят лицом к камере: ширина, высота и просвет под ними, метры. */
const UPRIGHT = { width: 4.2, height: 3.1, under: 0.05 };
/** С такого расстояния стоячие уголки растут, иначе вдали их не разглядеть, метры. */
const UPRIGHT_FROM = 28;
/** Камера низко за машиной: клин на дороге остался бы под нижним краем кадра. */
const REAR_WEDGE = { from: 2.7, height: 0.9, size: 0.55 };
/** Прямоугольник на дороге с картинкой лужи. */
function puddle(width: number, length: number): THREE.BufferGeometry {
  return new THREE.PlaneGeometry(width, length).rotateX(-Math.PI / 2);
}

/** Кольцо «Шаленства» вокруг машины: штрихов в полном круге и радиус, метры. */
const DIAL = { dashes: 28, radius: 3.3 };
/** Мелкий осколок живёт столько, крупная деталь за столько же долетает до обочины, секунды. */
const CHUNK_SECONDS = 1.4;
/** Больше кусков одновременно не летает. */
const CHUNK_LIMIT = 40;
const SCRAP = { steel: 0x53606c, amber: 0xffa81c, dark: 0x3a3d42 };

/** Кусок обшивки в полёте. */
interface Chunk {
  x: number;
  y: number;
  h: number;
  vx: number;
  vy: number;
  vh: number;
  age: number;
  spin: number;
  size: number;
  color: number;
  /** Крупная деталь падает сюда и остаётся до конца заезда. */
  rest: { x: number; y: number } | null;
}

/** Метров между клубами дыма за ракетой. */
const TRAIL_STEP = 0.75;

/** Всё оружие на трассе: ракеты, ловушки, взрывы, прицел и предупреждение. */
export class CombatMesh {
  readonly group = new THREE.Group();
  /** Камера стоит низко за машиной игрока. */
  rear = false;
  /** Летят ли обломки. */
  shards = true;
  private readonly rockets: Batch;
  private readonly oil: Batch;
  private readonly mines: Batch;
  private readonly lamps: Batch;
  private readonly rings: Batch;
  private readonly debris: Batch;
  private readonly wedges: Batch;
  private readonly marker: Batch;
  /** Те же уголки для вида сзади: лежачие оттуда не видны. */
  private readonly upright: Batch;
  /** Сколько «Шаленства» осталось: штрихи по кругу гаснут один за другим. */
  private readonly dial: Batch;
  private readonly batches: readonly Batch[];
  private readonly particles: Particles;
  /** Под какую машину сделаны уголки: для остальных они растягиваются. */
  private readonly markerFor = SHERSHEN;
  private chunks: Chunk[] = [];
  /** Что остаётся на трассе до конца заезда. */
  private readonly litter = new Litter();
  /** Чтобы найти обочину. */
  track: Track | null = null;
  private clock = 0;
  /** Где стоит камера. */
  private readonly eye = new THREE.Vector3();
  /** Где за каждой ракетой лёг последний клуб дыма. */
  private readonly trails = new Map<number, { x: number; y: number }>();

  constructor(particles: Particles) {
    this.particles = particles;
    const lit = new THREE.MeshLambertMaterial({ vertexColors: true });
    const plain = new THREE.MeshBasicMaterial();
    const overlay = new THREE.MeshBasicMaterial({ depthTest: false, transparent: true });

    const tube = (r0: number, r1: number, l: number, z: number, n = 10) =>
      new THREE.CylinderGeometry(r1, r0, l, n).rotateX(-Math.PI / 2).translate(0, 0, z);
    const fin = (angle: number) => new THREE.BoxGeometry(0.05, 0.42, 0.4).translate(0, 0.3, 0.5).rotateZ(angle);
    this.rockets = new Batch(
      painted([
        [tube(0.2, 0.2, 1.1, 0), 0xb9bec4],
        [tube(0.215, 0.215, 0.2, 0.1), 0xf2b01c],
        [tube(0.215, 0.215, 0.12, -0.42), 0x33373d],
        [tube(0.2, 0.02, 0.55, -0.82), 0xe0381f],
        [tube(0.14, 0.18, 0.16, 0.62), 0x25282d],
        ...[0, 1, 2, 3].map((i): [THREE.BufferGeometry, number] => [fin((i * Math.PI) / 2 + Math.PI / 4), 0xe0381f]),
      ]),
      lit,
      8,
    );
    this.oil = new Batch(
      puddle(TRAPS.oil.width * 1.12, TRAPS.oil.length * 1.1),
      new THREE.MeshLambertMaterial({ map: oilTexture(), transparent: true, depthWrite: false, emissive: 0x0b0a12 }),
      TRAP_LIMIT,
    );
    this.oil.mesh.receiveShadow = true;
    this.mines = new Batch(
      painted([
        [new THREE.CylinderGeometry(0.62, 0.8, 0.22, 14).translate(0, 0.11, 0), 0x3a3f46],
        [new THREE.CylinderGeometry(0.5, 0.62, 0.14, 14).translate(0, 0.29, 0), 0xf2b01c],
        [new THREE.CylinderGeometry(0.34, 0.42, 0.12, 12).translate(0, 0.42, 0), 0x25282d],
        ...[0, 1, 2, 3, 4, 5].map((i): [THREE.BufferGeometry, number] => [
          new THREE.BoxGeometry(0.26, 0.1, 0.14).translate(0.78, 0.08, 0).rotateY((i * Math.PI) / 3),
          0x6b7178,
        ]),
      ]),
      lit,
      TRAP_LIMIT,
    );
    this.lamps = new Batch(new THREE.CylinderGeometry(0.16, 0.2, 0.16, 10).translate(0, 0.54, 0), plain, TRAP_LIMIT);
    this.rings = new Batch(ring(0.86), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92 }), 2 * TRAP_LIMIT);
    this.debris = new Batch(new THREE.BoxGeometry(1, 0.35, 0.7), new THREE.MeshLambertMaterial({ color: 0xffffff }), CHUNK_LIMIT);
    this.wedges = new Batch(wedge(), overlay, 6);
    // Уголки лежат на дороге: соседние машины их закрывают, а не наоборот.
    this.marker = new Batch(brackets(this.markerFor.width + 1.6, this.markerFor.length + 1.6), plain, 2);
    this.upright = new Batch(
      brackets(UPRIGHT.width, UPRIGHT.height, 0.8, 0.17).rotateX(Math.PI / 2).translate(0, UPRIGHT.height / 2 + UPRIGHT.under, 0),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
      2,
    );
    this.dial = new Batch(new THREE.PlaneGeometry(0.5, 0.26).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }), DIAL.dashes * 4);
    this.dial.mesh.renderOrder = 5;
    this.wedges.mesh.renderOrder = 8;
    this.oil.mesh.renderOrder = 3;
    this.rings.mesh.renderOrder = 5;
    this.batches = [this.oil, this.rings, this.mines, this.lamps, this.rockets, this.debris, this.marker, this.upright, this.dial, this.wedges];
    this.group.add(this.litter.group, ...this.batches.map((b) => b.mesh));
  }

  /** Новый заезд: на экране ничего не остаётся от прошлого. */
  clear(): void {
    this.chunks = [];
    this.trails.clear();
    this.litter.clear();
  }

  onEvents(events: readonly WorldEvent[]): void {
    for (const e of events) {
      if (e.type === "launch") this.launch(e.x, e.y);
      if (e.type === "shot") this.shot(e);
      if (e.type === "crate") this.unpack(e.x, e.y);
      if (e.type === "drop" && e.trap === "oil") this.splash(e.x, e.y);
      if (e.type === "use" && e.item === "interceptor") this.launch(e.x, e.y);
      if (e.type === "use" && e.item === "repair") this.mend(e.x, e.y);
      if (e.type === "use" && e.item === "emp") this.wave(e.x, e.y, ITEMS.emp.radius, ITEM_TINT.emp);
      if (e.type === "use" && e.item === "frenzy") this.wave(e.x, e.y, 5, ITEM_TINT.frenzy);
      if (e.type === "use" && e.item === "impulse") this.wave(e.x, e.y, ITEMS.impulse.radius, ITEM_TINT.impulse);
      if (e.type === "intercept") {
        this.blast(e.x, e.y, false, 2.2);
        this.wave(e.x, e.y, 4, 0xffffff);
      }
      if (e.type === "blast") this.blast(e.x, e.y, e.cause === "mine" || e.hit, e.cause === "mine" ? TRAPS.mine.radius : 2.6);
    }
  }

  private launch(x: number, y: number): void {
    const { particles: p } = this;
    p.spawn({ x, y, h: ROCKET_HEIGHT, life: 0.12, from: 2.6, to: 1.2, sprite: SPRITE.flash, color: COLORS.flash, fade: COLORS.fire, alpha: 1, glow: 1, rise: 0 });
    for (let i = 0; i < 6; i++) {
      const a = p.random() * Math.PI * 2;
      const v = 1.5 + p.random() * 3;
      p.spawn({ x, y, h: ROCKET_HEIGHT, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vh: 0.6, life: 0.6 + p.random() * 0.4, from: 0.6, to: 1.9, sprite: SPRITE.smoke, color: COLORS.smoke, alpha: 0.55, drag: 3, extra: true });
    }
  }

  /** Дробь: вспышка у стволов, светлые росчерки до целей и искры там, куда прилетело. */
  private shot({ x, y, heading, ends }: Extract<WorldEvent, { type: "shot" }>): void {
    const { particles: p } = this;
    const muzzle = { x: x + Math.sin(heading) * 1.1, y: y + Math.cos(heading) * 1.1 };
    p.spawn({ ...muzzle, h: ROCKET_HEIGHT, life: 0.1, from: 3.4, to: 1.4, sprite: SPRITE.flash, color: COLORS.flash, fade: COLORS.fire, alpha: 1, glow: 1, rise: 0 });
    p.spawn({ ...muzzle, h: 0.1, life: 0.12, from: 7, to: 4, sprite: SPRITE.dot, color: COLORS.fire, alpha: 0.6, glow: 1, flat: true, rise: 0, extra: true });
    for (const end of ends) {
      const run = Math.hypot(end.x - muzzle.x, end.y - muzzle.y);
      const ux = (end.x - muzzle.x) / (run || 1);
      const uy = (end.y - muzzle.y) / (run || 1);
      for (let d = 0.6; d < run; d += 0.55) {
        const h = ROCKET_HEIGHT + (0.8 - ROCKET_HEIGHT) * (d / run);
        p.spawn({ x: muzzle.x + ux * d, y: muzzle.y + uy * d, h, vx: ux * 9, vy: uy * 9, life: 0.08 + (d / run) * 0.12, from: 0.5, to: 0.16, sprite: SPRITE.dot, color: COLORS.flash, fade: COLORS.fire, alpha: 1, glow: 1, rise: 0 });
      }
      if (end.hit) {
        this.sparks(end.x, end.y, 0.9, 7, 8);
        p.spawn({ x: end.x, y: end.y, h: 1, life: 0.12, from: 2.2, to: 0.8, sprite: SPRITE.flash, color: COLORS.flash, fade: COLORS.fire, alpha: 1, glow: 1, rise: 0 });
      } else p.spawn({ x: end.x, y: end.y, h: 0.2, vh: 0.8, life: 0.5, from: 0.5, to: 1.6, sprite: SPRITE.smoke, color: COLORS.smoke, alpha: 0.4, extra: true });
    }
    for (let i = 0; i < 5; i++) {
      const a = heading + (p.random() - 0.5) * 0.9;
      const v = 4 + p.random() * 5;
      p.spawn({ ...muzzle, h: ROCKET_HEIGHT, vx: Math.sin(a) * v, vy: Math.cos(a) * v, vh: 0.5, life: 0.5 + p.random() * 0.4, from: 0.7, to: 2.2, sprite: SPRITE.smoke, color: COLORS.smoke, alpha: 0.5, drag: 3.5, extra: true });
    }
  }

  /** Починка: светлые искры поднимаются вдоль кузова. */
  private mend(x: number, y: number): void {
    const { particles: p } = this;
    for (let i = 0; i < 14; i++) {
      const a = p.random() * Math.PI * 2;
      p.spawn({ x: x + Math.sin(a) * 1.3, y: y + Math.cos(a) * 1.9, h: 0.3 + p.random(), vh: 2.5 + p.random() * 2, life: 0.5 + p.random() * 0.3, from: 0.42, to: 0.12, sprite: SPRITE.dot, color: 0xe6fff6, fade: ITEM_TINT.repair, alpha: 1, glow: 1, rise: 0 });
    }
  }

  /** Волна по дороге до самого края действия: видно, кого она достала. */
  private wave(x: number, y: number, radius: number, color: number): void {
    const { particles: p } = this;
    // Кольцо на картинке занимает 0,87 её полуширины.
    const reach = (radius * 2) / 0.87;
    for (const [life, k] of [[0.42, 1], [0.32, 0.7]]) {
      p.spawn({ x, y, h: 0.12, life, from: 2, to: reach * k, sprite: SPRITE.ring, color: 0xffffff, fade: color, alpha: 0.95, glow: 0.8, flat: true, rise: 0 });
    }
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      p.spawn({ x: x + Math.sin(a) * 1.6, y: y + Math.cos(a) * 1.6, h: 0.4, vx: Math.sin(a) * 17, vy: Math.cos(a) * 17, life: 0.34, from: 1.1, to: 2, sprite: SPRITE.smoke, color: 0xd9c9b0, alpha: 0.5, drag: 2.5, rise: 0, extra: true });
    }
  }

  private splash(x: number, y: number): void {
    const { particles: p } = this;
    for (let i = 0; i < 8; i++) {
      const a = p.random() * Math.PI * 2;
      const v = 2 + p.random() * 2.5;
      p.spawn({ x, y, h: 0.8, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vh: 2 + p.random() * 2, life: 0.4 + p.random() * 0.25, from: 0.34, to: 0.14, sprite: SPRITE.dot, color: 0x0b0b12, alpha: 0.95, drag: 1, fall: 12, rise: 0 });
    }
  }

  /** Вспышка, огненный шар, дым, искры, обломки и копоть на дороге. */
  private blast(x: number, y: number, big: boolean, radius: number): void {
    const { particles: p } = this;
    const k = big ? 1 : 0.6;
    const around = (v: number) => {
      const a = p.random() * Math.PI * 2;
      const s = v * (0.35 + 0.65 * p.random());
      return { vx: Math.cos(a) * s, vy: Math.sin(a) * s };
    };
    this.litter.burn(x, y, radius * (big ? 0.95 : 0.7));
    p.spawn({ x, y, h: 0.1, life: 0.3, from: radius * 1.2, to: radius * 4.2, sprite: SPRITE.dot, color: COLORS.fire, alpha: 0.8, glow: 1, flat: true, rise: 0, extra: true });
    p.spawn({ x, y, h: 0.12, life: 0.34, from: radius * 0.7, to: radius * 2.3, sprite: SPRITE.ring, color: COLORS.flash, fade: COLORS.fire, alpha: 0.95, glow: 0.7, flat: true, rise: 0 });
    for (let i = 0; i < (big ? 9 : 5); i++) {
      p.spawn({ x, y, h: 0.7 + p.random(), ...around(5 * k), vh: 1.5 + p.random() * 2, life: 1.1 + p.random() * 0.9, from: 1.2 * k, to: 4 * k, sprite: SPRITE.smoke, color: 0x3a3532, fade: 0x7d7771, alpha: 0.78, drag: 2.6, rise: 0.25 });
    }
    for (let i = 0; i < (big ? 9 : 5); i++) {
      p.spawn({ x, y, h: 0.6 + p.random() * 0.8, ...around(7 * k), vh: 1 + p.random() * 2.5, life: 0.38 + p.random() * 0.34, from: 1.7 * k, to: 3 * k, sprite: SPRITE.smoke, color: 0xffc65a, fade: COLORS.ember, alpha: 0.95, glow: 0.75, drag: 4, rise: 0 });
    }
    p.spawn({ x, y, h: 1.2, life: 0.14, from: 5.4 * k, to: 3 * k, sprite: SPRITE.flash, color: COLORS.flash, fade: COLORS.fire, alpha: 1, glow: 1, rise: 0 });
    this.sparks(x, y, 0.7, big ? 14 : 8, 13 * k);
  }

  /** Пробой: белая вспышка на кузове, красное кольцо и куски обшивки. Столкновений у них нет. */
  breach({ x, y, vx, vy }: { x: number; y: number; vx: number; vy: number }, color: number): void {
    const { particles: p } = this;
    const along = { vx: vx * 0.8, vy: vy * 0.8, drag: 1 };
    p.spawn({ x, y, h: 1.3, ...along, life: 0.2, from: 7.5, to: 3.5, sprite: SPRITE.flash, color: 0xffffff, fade: COLORS.fire, alpha: 1, glow: 1, rise: 0 });
    p.spawn({ x, y, h: 0.12, ...along, life: 0.45, from: 2.5, to: 12, sprite: SPRITE.ring, color: 0xffd0c4, fade: COLORS.danger, alpha: 1, glow: 0.7, flat: true, rise: 0 });
    this.sparks(x, y, 1, 16, 16);
    // Крупные детали отлетают к обочине и остаются там, мелкие исчезают.
    for (let i = 0; i < 3; i++) this.shed(x + vx * 0.35, y + vy * 0.35, i === 0 ? SCRAP.dark : color, x, y);
    if (this.shards) this.scatter(x, y, vx, vy, 7, [SCRAP.dark, color, color]);
  }

  /** Ящик открыт: панели и уголки разлетаются, вспышка у земли. На дороге ничего не остаётся. */
  private unpack(x: number, y: number): void {
    const { particles: p } = this;
    p.spawn({ x, y, h: 0.9, life: 0.16, from: 3.6, to: 1.6, sprite: SPRITE.flash, color: 0xffffff, fade: SCRAP.amber, alpha: 1, glow: 1, rise: 0 });
    p.spawn({ x, y, h: 0.1, life: 0.3, from: 1.6, to: 5.4, sprite: SPRITE.ring, color: 0xfff0cc, fade: SCRAP.amber, alpha: 0.9, glow: 0.8, flat: true, rise: 0 });
    this.scatter(x, y, 0, 0, this.shards ? 8 : 3, [SCRAP.steel, SCRAP.amber]);
  }

  private scatter(x: number, y: number, vx: number, vy: number, n: number, colors: readonly number[]): void {
    const { particles: p } = this;
    for (let i = 0; i < n && this.chunks.length < CHUNK_LIMIT; i++) {
      const a = p.random() * Math.PI * 2;
      const v = 4 + p.random() * 6;
      this.chunks.push({ x, y, h: 1, vx: vx * 0.6 + Math.sin(a) * v, vy: vy * 0.6 + Math.cos(a) * v, vh: 4 + p.random() * 5, age: 0, spin: p.random() * 9, size: 0.2 + p.random() * 0.3, color: colors[i % colors.length], rest: null });
    }
  }

  /** Крупная деталь: летит из точки from к борту рядом с x, y и там лежит. */
  private shed(x: number, y: number, color: number, fromX: number, fromY: number): void {
    if (!this.track) return;
    const { particles: p } = this;
    const { path: id, s, offset } = locate(this.track, x, y);
    const path = pathOf(this.track, id);
    const at = path.closed ? path.wrap(s + (p.random() - 0.5) * 7) : s;
    const side = Math.sign(offset) || 1;
    const rest = path.offsetPoint(at, side * (path.at(at).halfWidth - 0.45 - p.random() * 0.5));
    const [vx, vy] = [(rest.x - fromX) / CHUNK_SECONDS, (rest.y - fromY) / CHUNK_SECONDS];
    const chunk: Chunk = { x: fromX, y: fromY, h: 1.1, vx, vy, vh: 6 + p.random() * 3, age: 0, spin: p.random() * 9, size: 0.75 + p.random() * 0.45, color, rest };
    if (this.shards && this.chunks.length < CHUNK_LIMIT) this.chunks.push(chunk);
    else this.settle(chunk);
  }

  private settle({ rest, size, spin, color }: Chunk): void {
    if (!rest) return;
    this.litter.part({ ...rest, h: size * 0.16, heading: spin, tilt: 0.22 * Math.sin(spin * 5), size: [size, size * 0.24, size * 0.7], color });
  }

  /** Удар о борт: содранная краска на бетоне и сорванный щит ограждения рядом. */
  dent(x: number, y: number, heading: number, side: number, color: number): void {
    const { particles: p } = this;
    const [s, c] = [Math.sin(heading), Math.cos(heading)];
    const at = (along: number, across: number) => ({ x: x + s * along + c * across * side, y: y + c * along - s * across * side });
    this.litter.part({ ...at(0, -0.05), h: 0.62, heading, tilt: 0, size: [0.08, 0.34, 2.1 + p.random()], color: 0x1c1d20 });
    this.litter.part({ ...at(0.5, -0.04), h: 0.46, heading, tilt: 0, size: [0.09, 0.1, 1.4 + p.random()], color });
    if (p.random() < 0.5) this.litter.part({ ...at(-0.6, -0.55), h: 0.13, heading: heading + 0.5 + p.random(), tilt: 0.28, size: [0.34, 0.06, 1.25], color: 0xd9581c });
  }

  /** Щит погасил удар: голубое кольцо и искры от оболочки. */
  guarded({ x, y, vx, vy }: { x: number; y: number; vx: number; vy: number }): void {
    const { particles: p } = this;
    p.spawn({ x, y, h: 0.12, vx: vx * 0.9, vy: vy * 0.9, life: 0.4, from: 4, to: 10, sprite: SPRITE.ring, color: 0xe4f7ff, fade: ITEM_TINT.shield, alpha: 1, glow: 0.9, flat: true, rise: 0 });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      p.spawn({ x: x + Math.sin(a) * 1.8, y: y + Math.cos(a) * 2.6, h: 0.5 + p.random() * 1.4, vx: vx * 0.9 + Math.sin(a) * 5, vy: vy * 0.9 + Math.cos(a) * 5, vh: 1 + p.random() * 2, life: 0.3 + p.random() * 0.25, from: 0.5, to: 0.12, sprite: SPRITE.dot, color: 0xe4f7ff, fade: ITEM_TINT.shield, alpha: 1, glow: 1, drag: 2, rise: 0 });
    }
  }

  /** Сноп искр. */
  sparks(x: number, y: number, h: number, n: number, speed: number): void {
    const { particles: p } = this;
    for (let i = 0; i < n; i++) {
      const a = p.random() * Math.PI * 2;
      const v = speed * (0.4 + 0.6 * p.random());
      p.spawn({ x, y, h, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vh: 1 + p.random() * 5, life: 0.22 + p.random() * 0.35, from: 0.34, to: 0.1, sprite: SPRITE.dot, color: 0xffd884, fade: 0xff7a1e, alpha: 1, glow: 1, drag: 1.6, fall: 14, rise: 0 });
    }
  }

  /** cars — где машины нарисованы в этом кадре. */
  update(
    sim: Simulation,
    player: Racer,
    cars: readonly { x: number; y: number; heading: number }[],
    alpha: number,
    frameSeconds: number,
    eye: THREE.Vector3,
  ): void {
    this.eye.copy(eye);
    this.clock += frameSeconds;
    for (const b of this.batches) b.begin();
    this.drawTraps(sim, player);
    this.drawRockets(sim, alpha);
    this.drawBreaches(sim, cars, frameSeconds);
    this.drawJams(sim, cars, frameSeconds);
    this.drawDials(sim, cars);
    this.drawDebris(frameSeconds);
    this.drawAim(sim, player, cars);
    this.drawThreats(sim, player, cars);
    for (const b of this.batches) b.end();
  }

  private drawDebris(dt: number): void {
    for (const c of this.chunks) {
      c.age += dt;
      const left = c.rest ? Math.min(dt, CHUNK_SECONDS - (c.age - dt)) : dt;
      c.x += c.vx * left;
      c.y += c.vy * left;
      c.vh -= 18 * dt;
      c.h += c.vh * dt;
      if (c.h < 0.1) {
        c.h = 0.1;
        c.vh = Math.abs(c.vh) * 0.35;
        if (!c.rest) {
          c.vx *= 0.6;
          c.vy *= 0.6;
        }
      }
      if (c.rest && c.age >= CHUNK_SECONDS) this.settle(c);
      const k = c.age >= CHUNK_SECONDS ? 0 : c.size * (c.rest ? 1 : Math.min(1, (CHUNK_SECONDS - c.age) * 3));
      if (k > 0) this.debris.add(c.x, c.y, c.h, c.spin + c.age * 11, k, k, k, c.color);
    }
    this.chunks = this.chunks.filter((c) => c.age < CHUNK_SECONDS);
  }

  private drawTraps(sim: Simulation, player: Racer): void {
    for (const t of sim.arsenal.traps) {
      // Ловушек к третьему кругу много: далёкие в кадр не попадают.
      if (Math.hypot(t.x - player.car.x, t.y - player.car.y) > TRAPS_SEEN) continue;
      const k = Math.min(1, 0.3 + t.age * 5);
      if (t.def.kind === "oil") {
        const { width, length } = TRAPS.oil;
        this.oil.add(t.x, t.y, 0.066, t.heading, (k * t.def.width) / width, 1, (k * t.def.length) / length, 0xffffff);
        continue;
      }
      const mine = t.owner === player.id;
      const live = armed(t);
      const beat = 0.5 + 0.5 * Math.sin(this.clock * 9 + t.id);
      this.mines.add(t.x, t.y, 0.02, t.heading, k, 1, k, 0xffffff);
      this.lamps.add(t.x, t.y, 0.02, 0, k, 1, k, live && beat > 0.4 ? (mine ? 0xffffff : 0xff5a36) : 0x5a1a12);
      const r = t.halfWidth * (live ? 0.94 + 0.06 * beat : Math.min(1, t.age / t.def.arm) * 0.9);
      const hex = mine ? COLORS.own : live && beat > 0.35 ? COLORS.danger : COLORS.dangerDim;
      this.rings.add(t.x, t.y, 0.07, 0, r * k, 1, r * k, hex);
      // Второе кольцо внутри отличает чужую мину и по форме.
      if (!mine && live) this.rings.add(t.x, t.y, 0.07, 0, r * k * 0.6, 1, r * k * 0.6, hex);
    }
  }

  private drawRockets(sim: Simulation, alpha: number): void {
    const { particles: p } = this;
    for (const id of this.trails.keys()) if (!sim.arsenal.rockets.some((r) => r.id === id)) this.trails.delete(id);
    for (const r of sim.arsenal.rockets) {
      const x = r.px + (r.x - r.px) * alpha;
      const y = r.py + (r.y - r.py) * alpha;
      const s = Math.sin(r.heading);
      const c = Math.cos(r.heading);
      this.rockets.add(x, y, ROCKET_HEIGHT, r.heading, 1.25, 1.25, 1.25, r.seeker ? ITEM_TINT.interceptor : 0xffffff);
      // Огонь живёт один-два кадра, поэтому всегда держится у сопла.
      const at = (d: number) => ({ x: x - s * d, y: y - c * d, h: ROCKET_HEIGHT });
      p.spawn({ ...at(1.1), life: 0.05, from: 1.5, to: 1.1, sprite: SPRITE.dot, color: COLORS.flash, fade: COLORS.fire, alpha: 1, glow: 1, rise: 0 });
      p.spawn({ ...at(1.5), life: 0.07, from: 1.2 + p.random() * 0.5, to: 0.5, sprite: SPRITE.smoke, color: 0xffb64a, fade: COLORS.ember, alpha: 1, glow: 0.9, rise: 0 });
      p.spawn({ ...at(1), h: 0.09, life: 0.05, from: 5.5, to: 5, sprite: SPRITE.dot, color: COLORS.fire, alpha: 0.35, glow: 1, flat: true, rise: 0, extra: true });
      // Клубы ложатся через равные метры, какой бы ни была частота кадров.
      const last = this.trails.get(r.id);
      const from = last ?? { x, y };
      const run = Math.hypot(x - from.x, y - from.y);
      const n = Math.floor(run / TRAIL_STEP);
      for (let i = 1; i <= n; i++) {
        const t = (i * TRAIL_STEP) / run;
        p.spawn({ x: from.x + (x - from.x) * t - s * 1.7, y: from.y + (y - from.y) * t - c * 1.7, h: ROCKET_HEIGHT, vx: (p.random() - 0.5) * 0.8, vy: (p.random() - 0.5) * 0.8, vh: 0.35, life: 0.8 + p.random() * 0.4, from: 0.55, to: 1.9, sprite: SPRITE.smoke, color: 0xf0e2cc, fade: 0xa9a49c, alpha: 0.55, rise: 0.1 });
      }
      if (!last) this.trails.set(r.id, { x, y });
      else if (n > 0) {
        const t = (n * TRAIL_STEP) / run;
        this.trails.set(r.id, { x: from.x + (x - from.x) * t, y: from.y + (y - from.y) * t });
      }
    }
  }

  private drawDials(sim: Simulation, cars: readonly { x: number; y: number; heading: number }[]): void {
    const { seconds, warn } = ITEMS.frenzy;
    sim.racers.forEach(({ fighter: { frenzy }, race }, i) => {
      if (frenzy === 0 || race.finish !== null) return;
      const { x, y, heading } = cars[i];
      const lit = Math.ceil((frenzy / seconds) * DIAL.dashes);
      const blink = frenzy < warn && Math.sin(frenzy * 50) < 0;
      for (let k = 0; k < lit && !blink; k++) {
        const a = heading + (k / DIAL.dashes) * Math.PI * 2;
        this.dial.add(x + Math.sin(a) * DIAL.radius, y + Math.cos(a) * DIAL.radius, 0.09, a, 1, 1, 1, k % 2 ? 0xff2a5a : 0xffa52a);
      }
    });
  }

  /** Пока оружие отключено, по нему бегают искры. */
  private drawJams(sim: Simulation, cars: readonly { x: number; y: number }[], frameSeconds: number): void {
    const { particles: p } = this;
    if (Math.floor(this.clock * 26) === Math.floor((this.clock - frameSeconds) * 26)) return;
    sim.racers.forEach((r, i) => {
      if (r.fighter.jam === 0) return;
      p.spawn({ x: cars[i].x + (p.random() - 0.5) * 2, y: cars[i].y + (p.random() - 0.5) * 3, h: 1.3 + p.random() * 0.9, vx: r.car.vx, vy: r.car.vy, life: 0.12, from: 0.7, to: 0.2, sprite: SPRITE.flash, color: 0xffffff, fade: ITEM_TINT.emp, alpha: 1, glow: 1, rise: 0 });
    });
  }

  /** За пробитой машиной тянется чёрный дым с огнём. */
  private drawBreaches(sim: Simulation, cars: readonly { x: number; y: number }[], frameSeconds: number): void {
    const { particles: p } = this;
    sim.racers.forEach((r, i) => {
      if (r.fighter.breach === 0 || Math.floor(this.clock * 22) === Math.floor((this.clock - frameSeconds) * 22)) return;
      const at = { x: cars[i].x + p.random() - 0.5, y: cars[i].y + p.random() - 0.5, h: 1.6, vx: r.car.vx * 0.35, vy: r.car.vy * 0.35 };
      p.spawn({ ...at, vh: 2.4, life: 1.2, from: 0.7, to: 2.6, sprite: SPRITE.smoke, color: COLORS.soot, fade: 0x55504c, alpha: 0.7, drag: 1.5, rise: 0.12 });
      p.spawn({ ...at, vh: 1.6, life: 0.3, from: 1, to: 0.4, sprite: SPRITE.smoke, color: 0xffb84a, fade: COLORS.ember, alpha: 0.9, glow: 0.8, rise: 0 });
    });
  }

  /** Уголки вокруг цели: только при прямой видимости, ярче, когда ракета готова. */
  private drawAim(
    sim: Simulation,
    player: Racer,
    cars: readonly { x: number; y: number; heading: number }[],
  ): void {
    if (player.mark) this.frame(cars[sim.racers.indexOf(player.mark)], player.mark, 1.16 + 0.04 * Math.sin(this.clock * 9), ITEM_TINT.interceptor);
    if (!player.aim) return;
    const { target } = player.aim;
    const ready = player.fighter.denial("front") === null;
    const k = ready ? 1 + 0.05 * Math.sin(this.clock * 12) : 1;
    this.frame(cars[sim.racers.indexOf(target)], target, k, ready ? COLORS.target : COLORS.targetIdle);
  }

  /** Уголки вокруг машины. */
  private frame({ x, y, heading }: { x: number; y: number; heading: number }, { def }: Racer, k: number, color: number): void {
    if (this.rear) {
      const dx = x - this.eye.x;
      const dy = y + this.eye.z;
      const grow = k * Math.max(1, Math.hypot(dx, dy) / UPRIGHT_FROM);
      this.upright.add(x, y, 0, Math.atan2(dx, dy), grow, grow, grow, color);
      return;
    }
    const w = (def.width + 1.6) / (this.markerFor.width + 1.6);
    const l = (def.length + 1.6) / (this.markerFor.length + 1.6);
    this.marker.add(x, y, 0.1, heading, k * w, 1, k * l, color);
  }

  private drawThreats(
    sim: Simulation,
    player: Racer,
    cars: readonly { x: number; y: number }[],
  ): void {
    const me = cars[sim.racers.indexOf(player)];
    const { from, height, size } = this.rear ? REAR_WEDGE : WEDGE;
    for (const t of threatsTo(sim, player)) {
      const heading = Math.atan2(t.x - me.x, t.y - me.y);
      // Ракета ещё далеко — клин горит ровно, вот-вот попадёт — мигает.
      const soon = t.eta !== null && t.eta < SOON;
      const beat = t.flying && !soon ? 0.4 : 0.5 + 0.5 * Math.sin(this.clock * (t.flying ? 40 : 14));
      const k = ((t.flying ? 2.6 : 2) + 0.35 * beat) * size;
      this.wedges.add(
        me.x + Math.sin(heading) * from,
        me.y + Math.cos(heading) * from,
        height,
        heading,
        k,
        1,
        k,
        t.flying && beat > 0.6 ? 0xffb3a6 : COLORS.danger,
      );
    }
  }
}
