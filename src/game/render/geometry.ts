import * as THREE from "three";
import type { Vec2 } from "../sim/spline";

// Сим x/y → мир x/-z. Поворот против часовой стрелки в симуляции — это +rotation.y.

export interface RibbonPoint extends Vec2 {
  /** Единичный вектор вдоль линии. */
  tx: number;
  ty: number;
  /** Высота дороги под точкой. */
  z?: number;
}

/** Плоская лента вдоль линии. Лежит на высоте h. */
export function ribbon(points: RibbonPoint[], width: number, h: number, closed = false) {
  const pos: number[] = [];
  const index: number[] = [];
  for (const p of points) {
    const nx = (p.ty * width) / 2;
    const ny = (-p.tx * width) / 2;
    const z = (p.z ?? 0) + h;
    pos.push(p.x - nx, z, -(p.y - ny), p.x + nx, z, -(p.y + ny));
  }
  const n = points.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = i * 2;
    const b = ((i + 1) % n) * 2;
    index.push(a, a + 1, b, a + 1, b + 1, b);
  }
  return flat(pos, index);
}

/** Плоская геометрия с нормалью вверх. */
export function flat(pos: number[], index: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  g.setIndex(index);
  return g;
}

/** Многоугольник с дырами на высоте h. */
export function area(outer: Vec2[], holes: Vec2[][], h: number): THREE.BufferGeometry {
  const toV = (pts: Vec2[]) => pts.map((p) => new THREE.Vector2(p.x, p.y));
  const contour = toV(outer);
  const inner = holes.map(toV);
  if (THREE.ShapeUtils.isClockWise(contour)) contour.reverse();
  for (const hole of inner) if (!THREE.ShapeUtils.isClockWise(hole)) hole.reverse();
  const faces = THREE.ShapeUtils.triangulateShape(contour, inner);
  const pos = [contour, ...inner].flat().flatMap((v) => [v.x, h, -v.y]);
  return flat(pos, faces.flat());
}
