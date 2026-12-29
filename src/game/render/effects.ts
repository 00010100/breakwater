import * as THREE from "three";
import { flat } from "./geometry";

const matrix = new THREE.Matrix4();
const position = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const size = new THREE.Vector3();
const color = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Одинаковые предметы одним вызовом отрисовки. Каждый кадр список
 * заполняется заново: begin → add → end.
 */
export class Batch {
  readonly mesh: THREE.InstancedMesh;
  private used = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, limit: number) {
    this.mesh = new THREE.InstancedMesh(geometry, material, limit);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Цвета заводим сразу: иначе материал соберётся без них.
    for (let i = 0; i < limit; i++) this.mesh.setColorAt(i, color.setHex(0xffffff));
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  begin(): void {
    this.used = 0;
  }

  /** x, y — координаты симуляции, h — высота, heading — куда смотрит нос. */
  add(x: number, y: number, h: number, heading: number, sx: number, sy: number, sz: number, hex: number): void {
    if (this.used >= this.mesh.instanceMatrix.count) return;
    position.set(x, h, -y);
    rotation.setFromAxisAngle(UP, -heading);
    size.set(sx, sy, sz);
    this.mesh.setMatrixAt(this.used, matrix.compose(position, rotation, size));
    this.mesh.setColorAt(this.used, color.setHex(hex));
    this.used += 1;
  }

  end(): void {
    // Пустой список не тратит вызов отрисовки.
    this.mesh.visible = this.used > 0;
    this.mesh.count = this.used;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

/** Склеить простые геометрии в одну, каждая со своим цветом вершин. */
export function painted(parts: readonly [THREE.BufferGeometry, number][]): THREE.BufferGeometry {
  const pos: number[] = [];
  const normal: number[] = [];
  const tint: number[] = [];
  for (const [part, hex] of parts) {
    const g = part.index ? part.toNonIndexed() : part;
    pos.push(...g.attributes.position.array);
    normal.push(...g.attributes.normal.array);
    color.setHex(hex);
    for (let i = 0; i < g.attributes.position.count; i++) tint.push(color.r, color.g, color.b);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  out.setAttribute("color", new THREE.Float32BufferAttribute(tint, 3));
  return out;
}

/** Плоское кольцо с внешним радиусом 1. inner — доля, которую занимает дыра. */
export function ring(inner: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const index: number[] = [];
  const n = 40;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pos.push(Math.cos(a) * inner, 0, Math.sin(a) * inner, Math.cos(a), 0, Math.sin(a));
    const j = i * 2;
    const k = ((i + 1) % n) * 2;
    index.push(j, k, j + 1, j + 1, k, k + 1);
  }
  return flat(pos, index);
}

/** Цвета масла от середины к краю: тёмное пятно с радужной каймой. */
const OIL_RINGS: readonly [number, number][] = [
  [0, 0x0c0d14],
  [0.4, 0x141a2b],
  [0.58, 0x47307a],
  [0.7, 0x23707f],
  [0.8, 0x7a5a2c],
  [0.88, 0x14121c],
  [1, 0x08090d],
];

/** Клякса, вписанная в прямоугольник width × length. */
export function oilPatch(width: number, length: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const tint: number[] = [];
  const index: number[] = [];
  const n = 36;
  OIL_RINGS.forEach(([k, hex], row) => {
    color.setHex(hex);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      // Скруглённый прямоугольник: клякса занимает почти всю зону, где скользко.
      const square = 1 / Math.pow(Math.pow(Math.abs(c), 3.5) + Math.pow(Math.abs(s), 3.5), 1 / 3.5);
      const wobble = 1 - 0.07 * k * (1 + Math.sin(a * 5 + 1) * 0.7 + Math.sin(a * 8) * 0.3);
      const r = k * square * wobble;
      pos.push((c * r * width) / 2, 0, (s * r * length) / 2);
      tint.push(color.r, color.g, color.b);
      if (row === 0) continue;
      const here = row * n + i;
      const next = row * n + ((i + 1) % n);
      index.push(here - n, next - n, here, here, next - n, next);
    }
  });
  const g = flat(pos, index);
  g.setAttribute("color", new THREE.Float32BufferAttribute(tint, 3));
  return g;
}

/** Клин остриём вперёд (к -z), длина 1, ширина 1.3. */
export const wedge = (): THREE.BufferGeometry =>
  flat([0, 0, -1, -0.65, 0, 0, 0, 0, -0.25, 0.65, 0, 0], [0, 1, 2, 0, 2, 3]);

/** Четыре уголка вокруг прямоугольника w × l. */
export function brackets(w: number, l: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const index: number[] = [];
  const arm = 0.9;
  const thick = 0.28;
  const quad = (x0: number, z0: number, x1: number, z1: number) => {
    const i = pos.length / 3;
    pos.push(x0, 0, z0, x1, 0, z0, x0, 0, z1, x1, 0, z1);
    index.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
  };
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x = (sx * w) / 2;
      const z = (sz * l) / 2;
      const [ax, bx] = [x, x - sx * arm].sort((p, q) => p - q);
      const [az, bz] = [z, z - sz * arm].sort((p, q) => p - q);
      quad(ax, Math.min(z, z - sz * thick), bx, Math.max(z, z - sz * thick));
      quad(Math.min(x, x - sx * thick), az, Math.max(x, x - sx * thick), bz);
    }
  }
  return flat(pos, index);
}
