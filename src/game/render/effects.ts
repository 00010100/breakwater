import * as THREE from "three";
import { FLOOR, type Footing } from "../sim/relief";
import { flat } from "./geometry";

const matrix = new THREE.Matrix4();
const position = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const size = new THREE.Vector3();
const color = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);
const normal = new THREE.Vector3();
const tilt = new THREE.Quaternion();
/** Повернуть предмет так, чтобы он лежал на плоскости дороги. */
export function layOn(q: THREE.Quaternion, { gx, gy }: Readonly<Footing>): THREE.Quaternion {
  return gx === 0 && gy === 0 ? q : q.premultiply(tilt.setFromUnitVectors(UP, normal.set(-gx, 1, gy).normalize()));
}

/**
 * Одинаковые предметы одним вызовом отрисовки. Каждый кадр список
 * заполняется заново: begin → add → end.
 */
export class Batch {
  readonly mesh: THREE.InstancedMesh;
  /** Дорога под следующими предметами: высота считается от неё, и лежат они вдоль неё. */
  on: Readonly<Footing> = FLOOR;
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
    this.on = FLOOR;
  }

  /** x, y — координаты симуляции, h — высота, heading — куда смотрит нос. */
  add(x: number, y: number, h: number, heading: number, sx: number, sy: number, sz: number, hex: number): void {
    if (this.used >= this.mesh.instanceMatrix.count) return;
    position.set(x, h + this.on.z, -y);
    layOn(rotation.setFromAxisAngle(UP, -heading), this.on);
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
