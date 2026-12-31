import * as THREE from "three";
import { FLOOR, type Footing } from "../sim/relief";
import { particleAtlas } from "./textures";

/** Клетки картинки частиц. */
export const SPRITE = { smoke: 0, dot: 1, flash: 2, ring: 3 } as const;

export interface Particle {
  x: number;
  y: number;
  /** Высота над дорогой. */
  h: number;
  vx?: number;
  vy?: number;
  vh?: number;
  life: number;
  /** Размер в начале и в конце жизни, метры. */
  from: number;
  to: number;
  sprite: number;
  /** Цвет в начале и в конце. */
  color: number;
  fade?: number;
  alpha: number;
  /** 0 — закрывает фон, как дым, 1 — светится, как огонь. */
  glow?: number;
  /** Лежит на дороге. */
  flat?: boolean;
  /** Торможение о воздух, 1/с. */
  drag?: number;
  /** Ускорение вниз, м/с². */
  fall?: number;
  /** Сколько жизни уходит на появление, 0–1. */
  rise?: number;
  /** Украшение: на слабом устройстве такие не рисуются. */
  extra?: boolean;
}

const tint = new THREE.Color();

/**
 * Дым, огонь, искры, вспышки и пятна копоти: все частицы одним вызовом.
 * Смешивание с умноженной прозрачностью: одна и та же сетка рисует и плотный
 * дым, и свечение. Самая старая частица уступает место новой.
 */
export class Particles {
  readonly mesh: THREE.InstancedMesh;
  /** Сколько частиц живёт одновременно, не больше предела буфера. */
  budget: number;
  /** Рисовать ли украшения. */
  extras = true;
  private readonly place: THREE.InstancedBufferAttribute;
  private readonly tone: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly lean: THREE.InstancedBufferAttribute;
  private list: (Required<Particle> & { age: number; spin: number; floor: number; gx: number; gy: number })[] = [];
  private seed = 1;
  /** Дорога под следующими частицами: их высота считается от неё. */
  on: Readonly<Footing> = FLOOR;

  constructor(limit: number) {
    this.budget = limit;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.place = new THREE.InstancedBufferAttribute(new Float32Array(limit * 4), 4);
    this.tone = new THREE.InstancedBufferAttribute(new Float32Array(limit * 4), 4);
    this.look = new THREE.InstancedBufferAttribute(new Float32Array(limit * 4), 4);
    this.lean = new THREE.InstancedBufferAttribute(new Float32Array(limit * 2), 2);
    for (const [name, attr] of [["aPlace", this.place], ["aTone", this.tone], ["aLook", this.look], ["aLean", this.lean]] as const) {
      attr.setUsage(THREE.DynamicDrawUsage);
      quad.setAttribute(name, attr);
    }
    const material = new THREE.ShaderMaterial({
      uniforms: { uAtlas: { value: particleAtlas() } },
      vertexShader: /* glsl */ `
        attribute vec4 aPlace;
        attribute vec4 aTone;
        attribute vec4 aLook;
        attribute vec2 aLean;
        varying vec2 vUv;
        varying vec4 vTone;
        varying float vGlow;
        void main() {
          float c = cos(aLook.x);
          float s = sin(aLook.x);
          vec2 q = mat2(c, s, -s, c) * position.xy * aPlace.w;
          vec4 p;
          if (aLook.w > 0.5) {
            p = viewMatrix * vec4(aPlace.x + q.x, aPlace.y + dot(q, aLean), aPlace.z + q.y, 1.0);
          } else {
            p = viewMatrix * vec4(aPlace.xyz, 1.0);
            p.xy += q;
          }
          gl_Position = projectionMatrix * p;
          vec2 cell = vec2(mod(aLook.y, 2.0), floor(aLook.y / 2.0));
          vUv = (cell + clamp(uv, 0.01, 0.99)) * 0.5;
          vTone = aTone;
          // Клуб у самого объектива закрыл бы весь кадр: вблизи камеры с перспективой он тает.
          if (projectionMatrix[2][3] < -0.5) vTone.a *= smoothstep(aPlace.w * 0.8 + 1.0, aPlace.w * 1.5 + 3.5, -p.z);
          vGlow = aLook.z;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uAtlas;
        varying vec2 vUv;
        varying vec4 vTone;
        varying float vGlow;
        void main() {
          vec4 t = texture2D(uAtlas, vUv);
          float a = t.a * vTone.a;
          if (a < 0.004) discard;
          // Сначала в цвета экрана, потом на прозрачность: иначе края темнеют.
          vec3 c = linearToOutputTexel(vec4(vTone.rgb * t.rgb, 1.0)).rgb;
          gl_FragColor = vec4(c * a, a * (1.0 - vGlow));
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(quad, material, limit);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.count = 0;
  }

  get size(): number {
    return this.list.length;
  }

  /** Повторяемая «случайность» 0–1: одинаковый заезд выглядит одинаково. */
  random(): number {
    this.seed = (Math.imul(this.seed, 1103515245) + 12345) >>> 0;
    return ((this.seed >>> 8) & 0xffff) / 0x10000;
  }

  spawn(p: Particle): void {
    if (p.extra && !this.extras) return;
    while (this.list.length >= this.budget) this.list.shift();
    this.list.push({
      vx: 0,
      vy: 0,
      vh: 0,
      fade: p.color,
      glow: 0,
      flat: false,
      drag: 2,
      fall: 0,
      rise: 0.08,
      extra: false,
      ...p,
      h: p.h + this.on.z,
      floor: this.on.z + (p.flat ? 0 : 0.12),
      gx: this.on.gx,
      gy: this.on.gy,
      age: 0,
      spin: this.random() * Math.PI * 2,
    });
  }

  clear(): void {
    this.list = [];
  }

  update(dt: number): void {
    const { place, tone, look, lean } = this;
    let n = 0;
    for (const p of this.list) {
      p.age += dt;
      const t = p.age / p.life;
      if (t >= 1) continue;
      const slow = Math.exp(-p.drag * dt);
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vh -= p.fall * dt;
      p.h = Math.max(p.floor, p.h + p.vh * dt);
      p.vx *= slow;
      p.vy *= slow;
      p.vh *= slow;
      const size = p.from + (p.to - p.from) * (1 - (1 - t) * (1 - t));
      place.setXYZW(n, p.x, p.h, -p.y, size);
      tint.setHex(p.color);
      const { r, g, b } = tint;
      tint.setHex(p.fade);
      const alpha = p.alpha * Math.min(1, t / Math.max(0.001, p.rise)) * (1 - t) ** 1.3;
      tone.setXYZW(n, r + (tint.r - r) * t, g + (tint.g - g) * t, b + (tint.b - b) * t, alpha);
      look.setXYZW(n, p.spin + (p.flat ? 0 : t * 0.7), p.sprite, p.glow, p.flat ? 1 : 0);
      lean.setXY(n, p.gx, -p.gy);
      n++;
    }
    this.list = this.list.filter((p) => p.age < p.life);
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    for (const attr of [place, tone, look, lean]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, n * attr.itemSize);
      attr.needsUpdate = true;
    }
  }
}

/** Сторона клетки карты, в которой следы рисуются вместе, метры. */
const SKID_CELL = 64;
/** Столько отрезков помещается в клетку: дальше новые ложатся вместо самых старых. */
const SKID_LIMIT = 900;
/** Свежий след темнее. За столько секунд он стирается до постоянного. */
const SKID_FRESH = 12;
const SKID_WORN = 0.5;
const SKID_WIDTH = 0.26;

/** Следы в одной клетке карты. */
interface SkidTile {
  mesh: THREE.Mesh;
  pos: THREE.BufferAttribute;
  born: THREE.BufferAttribute;
  used: number;
}

/** Чёрные следы от скользящих колёс. Остаются до конца заезда. */
export class SkidMarks {
  readonly group = new THREE.Group();
  private readonly tiles = new Map<string, SkidTile>();
  private readonly index: THREE.BufferAttribute;
  private readonly material: THREE.ShaderMaterial;
  private readonly time = { value: 0 };
  /** Последняя точка следа каждого колеса. null — колесо не скользит. */
  private readonly last = new Map<number, { x: number; y: number; ax: number; ay: number; az: number; bx: number; by: number; bz: number }>();

  constructor() {
    const index: number[] = [];
    for (let i = 0; i < SKID_LIMIT; i++) index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2);
    this.index = new THREE.BufferAttribute(new Uint16Array(index), 1);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uTime: this.time },
      vertexShader: /* glsl */ `
        uniform float uTime;
        attribute vec2 aBorn;
        varying float vA;
        void main() {
          vA = aBorn.y * mix(1.0, ${SKID_WORN.toFixed(2)}, smoothstep(${(SKID_FRESH * 0.3).toFixed(1)}, ${SKID_FRESH.toFixed(1)}, uTime - aBorn.x));
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying float vA;
        void main() {
          gl_FragColor = vec4(0.012, 0.012, 0.014, vA);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  clear(): void {
    for (const { mesh } of this.tiles.values()) {
      mesh.geometry.dispose();
      mesh.removeFromParent();
    }
    this.tiles.clear();
    this.last.clear();
  }

  tick(dt: number): void {
    this.time.value += dt;
  }

  private tile(x: number, y: number): SkidTile {
    const [i, j] = [Math.floor(x / SKID_CELL), Math.floor(y / SKID_CELL)];
    const key = `${i},${j}`;
    let tile = this.tiles.get(key);
    if (!tile) {
      const g = new THREE.BufferGeometry();
      const pos = new THREE.BufferAttribute(new Float32Array(SKID_LIMIT * 12), 3).setUsage(THREE.DynamicDrawUsage);
      const born = new THREE.BufferAttribute(new Float32Array(SKID_LIMIT * 8), 2).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute("position", pos);
      g.setAttribute("aBorn", born);
      g.setIndex(this.index);
      g.setDrawRange(0, 0);
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3((i + 0.5) * SKID_CELL, 0, -(j + 0.5) * SKID_CELL), SKID_CELL * 0.75 + 16);
      const mesh = new THREE.Mesh(g, this.material);
      mesh.renderOrder = 3;
      this.group.add(mesh);
      this.tiles.set(key, (tile = { mesh, pos, born, used: 0 }));
    }
    return tile;
  }

  /** Колесо wheel скользит в точке x, y с силой 0–1. 0 обрывает след. on — дорога под колесом. */
  mark(wheel: number, x: number, y: number, force: number, { z, gx, gy }: Readonly<Footing> = FLOOR): void {
    if (force <= 0.02) {
      this.last.delete(wheel);
      return;
    }
    const from = this.last.get(wheel);
    if (!from) {
      this.last.set(wheel, { x, y, ax: x, ay: y, az: z, bx: x, by: y, bz: z });
      return;
    }
    const dx = x - from.x;
    const dy = y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) return;
    if (len > 5) {
      // Машину переставили.
      this.last.delete(wheel);
      return;
    }
    const nx = (dy / len) * (SKID_WIDTH / 2);
    const ny = (-dx / len) * (SKID_WIDTH / 2);
    const start = from.ax === from.bx && from.ay === from.by;
    const a = start ? [from.x - nx, from.y - ny, from.az] : [from.ax, from.ay, from.az];
    const b = start ? [from.x + nx, from.y + ny, from.bz] : [from.bx, from.by, from.bz];
    const c = [x - nx, y - ny, z - gx * nx - gy * ny];
    const d = [x + nx, y + ny, z + gx * nx + gy * ny];
    const { mesh, pos, born, used } = this.tile(x, y);
    const i = used % SKID_LIMIT;
    [a, b, c, d].forEach(([px, py, pz], k) => {
      pos.setXYZ(i * 4 + k, px, pz + 0.062, -py);
      born.setXY(i * 4 + k, this.time.value, force * 0.5);
    });
    pos.addUpdateRange(i * 12, 12);
    pos.needsUpdate = true;
    born.addUpdateRange(i * 8, 8);
    born.needsUpdate = true;
    this.tile(x, y).used += 1;
    mesh.geometry.setDrawRange(0, Math.min(SKID_LIMIT, used + 1) * 6);
    this.last.set(wheel, { x, y, ax: c[0], ay: c[1], az: c[2], bx: d[0], by: d[1], bz: d[2] });
  }
}
