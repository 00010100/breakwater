import * as THREE from "three";

// Простые формы, из которых собраны порт, машина и гараж. Все детали одного
// предмета сливаются в одну геометрию: цвет в вершинах, рисунок из атласа.

export type V3 = readonly [number, number, number];

/** Прямоугольник атласа, доли 0–1. */
export interface Region {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** Цвет числом или множитель: больше 1 светится. */
export type Tint = number | readonly [number, number, number];

const scratch = new THREE.Color();
const rgb = (tint: Tint): readonly [number, number, number] => {
  if (typeof tint !== "number") return tint;
  scratch.setHex(tint);
  return [scratch.r, scratch.g, scratch.b];
};

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const mix3 = (a: V3, b: V3, t: number): V3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Координаты картинки для грани с нормалью n: по два числа на точку. */
export type Projection = (points: readonly V3[], n: V3) => number[];

/** Сколько метров предмета приходится на ширину клетки с потёртостями. */
const PLAIN_METRES = 3;

/** Накапливает треугольники одного предмета. */
export class Model {
  readonly pos: number[] = [];
  readonly normal: number[] = [];
  readonly uv: number[] = [];
  readonly color: number[] = [];
  /** Клетка атласа с потёртостями: из неё берут рисунок все детали без своего. */
  private readonly plain: Region;
  /** Своя развёртка вместо потёртостей: раскраска кузова. */
  private readonly project: Projection | undefined;

  constructor(plain: Region, project?: Projection) {
    this.plain = plain;
    this.project = project;
  }

  /** Пустой предмет с тем же рисунком. */
  fresh(): Model {
    return new Model(this.plain, this.project);
  }

  get triangles(): number {
    return this.pos.length / 9;
  }

  /** Рисунок для детали без своей картинки: проекция вдоль самой длинной оси нормали. */
  private plainUv(points: readonly V3[], n: V3): number[] {
    if (this.project) return this.project(points, n);
    const ax = Math.abs(n[0]);
    const ay = Math.abs(n[1]);
    const az = Math.abs(n[2]);
    const flat = points.map((p): [number, number] =>
      ay >= ax && ay >= az ? [p[0], p[2]] : ax >= az ? [p[2], p[1]] : [p[0], p[1]],
    );
    const u0 = Math.min(...flat.map((p) => p[0]));
    const v0 = Math.min(...flat.map((p) => p[1]));
    const size = Math.max(
      PLAIN_METRES,
      ...flat.map((p) => Math.max(p[0] - u0, p[1] - v0) * 1.001),
    );
    // Сдвиг по клетке зависит от места детали: соседние не повторяют друг друга.
    const free = (from: number, extent: number) => {
      const x = Math.abs(Math.sin(from * 12.9898 + size) * 43758.5453) % 1;
      return x * (1 - extent / size);
    };
    const du = free(u0, Math.max(...flat.map((p) => p[0])) - u0);
    const dv = free(v0, Math.max(...flat.map((p) => p[1])) - v0);
    const { plain: r } = this;
    return flat.flatMap(([u, v]) => [
      r.u0 + (r.u1 - r.u0) * ((u - u0) / size + du),
      r.v0 + (r.v1 - r.v0) * ((v - v0) / size + dv),
    ]);
  }

  /** Треугольник против часовой стрелки. */
  tri(a: V3, b: V3, c: V3, tint: Tint, uv?: readonly number[], normals?: readonly [V3, V3, V3]): this {
    const n = unit(cross(sub(b, a), sub(c, a)));
    const color = rgb(tint);
    const map = uv ?? this.plainUv([a, b, c], n);
    this.pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) {
      this.normal.push(...(normals ? normals[i] : n));
      this.color.push(...color);
    }
    this.uv.push(...map);
    return this;
  }

  /** Четырёхугольник против часовой стрелки. region — картинка: a в левом нижнем углу. */
  quad(a: V3, b: V3, c: V3, d: V3, tint: Tint, region?: Region): this {
    const n = unit(cross(sub(c, a), sub(d, b)));
    const uv = region
      ? [region.u0, region.v0, region.u1, region.v0, region.u1, region.v1, region.u0, region.v1]
      : this.plainUv([a, b, c, d], n);
    const at = (i: number) => [uv[i * 2], uv[i * 2 + 1]];
    this.tri(a, b, c, tint, [...at(0), ...at(1), ...at(2)]);
    return this.tri(a, c, d, tint, [...at(0), ...at(2), ...at(3)]);
  }

  /** Коробка с фаской по всем рёбрам. Середина в (x, y, z). */
  box(w: number, h: number, d: number, tint: Tint, at: V3 = [0, 0, 0], bevel = 0, faces: Partial<Record<Face, Region | null>> = {}): this {
    const [cx, cy, cz] = at;
    const X = w / 2;
    const Y = h / 2;
    const Z = d / 2;
    const b = Math.min(bevel, X * 0.9, Y * 0.9, Z * 0.9);
    const p = (x: number, y: number, z: number): V3 => [cx + x, cy + y, cz + z];
    const side = (face: Face, q: [V3, V3, V3, V3]) => {
      const region = faces[face];
      if (region !== null) this.quad(...q, tint, region);
    };
    side("top", [p(-X + b, Y, Z - b), p(X - b, Y, Z - b), p(X - b, Y, -Z + b), p(-X + b, Y, -Z + b)]);
    side("bottom", [p(-X + b, -Y, -Z + b), p(X - b, -Y, -Z + b), p(X - b, -Y, Z - b), p(-X + b, -Y, Z - b)]);
    side("back", [p(-X + b, -Y + b, Z), p(X - b, -Y + b, Z), p(X - b, Y - b, Z), p(-X + b, Y - b, Z)]);
    side("front", [p(X - b, -Y + b, -Z), p(-X + b, -Y + b, -Z), p(-X + b, Y - b, -Z), p(X - b, Y - b, -Z)]);
    side("right", [p(X, -Y + b, Z - b), p(X, -Y + b, -Z + b), p(X, Y - b, -Z + b), p(X, Y - b, Z - b)]);
    side("left", [p(-X, -Y + b, -Z + b), p(-X, -Y + b, Z - b), p(-X, Y - b, Z - b), p(-X, Y - b, -Z + b)]);
    if (b === 0) return this;
    const s = [-1, 1];
    for (const i of s) {
      for (const j of s) {
        // Рёбра вдоль x, y и z.
        const ex: [V3, V3, V3, V3] = [p(-X + b, i * Y, j * (Z - b)), p(X - b, i * Y, j * (Z - b)), p(X - b, i * (Y - b), j * Z), p(-X + b, i * (Y - b), j * Z)];
        this.outward(ex, at, tint);
        const ey: [V3, V3, V3, V3] = [p(i * X, -Y + b, j * (Z - b)), p(i * X, Y - b, j * (Z - b)), p(i * (X - b), Y - b, j * Z), p(i * (X - b), -Y + b, j * Z)];
        this.outward(ey, at, tint);
        const ez: [V3, V3, V3, V3] = [p(i * X, j * (Y - b), -Z + b), p(i * X, j * (Y - b), Z - b), p(i * (X - b), j * Y, Z - b), p(i * (X - b), j * Y, -Z + b)];
        this.outward(ez, at, tint);
        for (const k of s) {
          const a = p(i * X, j * (Y - b), k * (Z - b));
          const c = p(i * (X - b), j * Y, k * (Z - b));
          const e = p(i * (X - b), j * (Y - b), k * Z);
          if (i * j * k > 0) this.tri(a, c, e, tint);
          else this.tri(a, e, c, tint);
        }
      }
    }
    return this;
  }

  /** Четырёхугольник, развёрнутый наружу от середины предмета. */
  private outward(q: [V3, V3, V3, V3], from: V3, tint: Tint): void {
    const n = cross(sub(q[2], q[0]), sub(q[3], q[1]));
    const m = mix3(q[0], q[2], 0.5);
    const out = sub(m, from);
    const dot = n[0] * out[0] + n[1] * out[1] + n[2] * out[2];
    if (dot > 0) this.quad(...q, tint);
    else this.quad(q[3], q[2], q[1], q[0], tint);
  }

  /** Балка между двумя точками, сечение w × h. */
  beam(a: V3, b: V3, w: number, h: number, tint: Tint, bevel = 0): this {
    const length = Math.hypot(...sub(b, a));
    const part = new Model(this.plain).box(w, h, length, tint, [0, 0, 0], bevel);
    const m = new THREE.Matrix4();
    const from = new THREE.Vector3(...a);
    const to = new THREE.Vector3(...b);
    const up = Math.abs(to.y - from.y) > length * 0.98 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    m.lookAt(from, to, up);
    m.setPosition(from.add(to).multiplyScalar(0.5));
    return this.merge(part, m);
  }

  /**
   * Тело из сечений: соседние соединяются гранями. Точки каждого сечения идут
   * против часовой стрелки, если смотреть с конца ряда на его начало.
   */
  loft(sections: readonly (readonly V3[])[], tint: Tint | ((row: number, i: number) => Tint), caps = true, closed = true): this {
    const pick = typeof tint === "function" ? tint : () => tint;
    for (let r = 0; r + 1 < sections.length; r++) {
      const a = sections[r];
      const b = sections[r + 1];
      const n = a.length;
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        const j = (i + 1) % n;
        this.quad(a[i], a[j], b[j], b[i], pick(r, i));
      }
    }
    if (caps) {
      const first = sections[0];
      const last = sections[sections.length - 1];
      for (let i = 1; i + 1 < first.length; i++) {
        this.tri(first[0], first[i + 1], first[i], pick(0, i));
        this.tri(last[0], last[i], last[i + 1], pick(sections.length - 2, i));
      }
    }
    return this;
  }

  /** Готовая геометрия Three.js. */
  geometry(g: THREE.BufferGeometry, tint: Tint, matrix?: THREE.Matrix4): this {
    const src = g.index ? g.toNonIndexed() : g;
    const pos = src.attributes.position;
    const nor = src.attributes.normal;
    const read = (attr: typeof pos, i: number): V3 => [attr.getX(i), attr.getY(i), attr.getZ(i)];
    const part = new Model(this.plain);
    for (let i = 0; i < pos.count; i += 3) {
      part.tri(read(pos, i), read(pos, i + 1), read(pos, i + 2), tint, undefined, [
        read(nor, i),
        read(nor, i + 1),
        read(nor, i + 2),
      ]);
    }
    return this.merge(part, matrix);
  }

  /** Цилиндр или конус. axis — вдоль какой оси стоит, r0 — радиус в начале оси. */
  cylinder(r0: number, r1: number, length: number, sides: number, tint: Tint, at: V3 = [0, 0, 0], axis: "x" | "y" | "z" = "y", smooth = true): this {
    const g = new THREE.CylinderGeometry(r1, r0, length, sides);
    if (axis === "x") g.rotateZ(-Math.PI / 2);
    if (axis === "z") g.rotateX(Math.PI / 2);
    g.translate(...at);
    if (smooth) return this.geometry(g, tint);
    const flat = g.toNonIndexed();
    flat.computeVertexNormals();
    return this.geometry(flat, tint);
  }

  /** Труба по точкам: шланги, канаты, перила. */
  pipe(points: readonly V3[], radius: number, sides: number, tint: Tint, steps = points.length * 3): this {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    return this.geometry(new THREE.TubeGeometry(curve, steps, radius, sides), tint);
  }

  /** Добавить другой предмет. tint умножает его цвета. */
  merge(other: Model, matrix?: THREE.Matrix4, tint?: Tint): this {
    const k = tint === undefined ? null : rgb(tint);
    if (!matrix) {
      push(this.pos, other.pos);
      push(this.normal, other.normal);
    } else {
      const v = new THREE.Vector3();
      const nm = new THREE.Matrix3().getNormalMatrix(matrix);
      const flip = matrix.determinant() < 0;
      for (let i = 0; i < other.pos.length; i += 9) {
        // Зеркальная копия выворачивает треугольники: меняем порядок вершин.
        for (const o of flip ? [0, 6, 3] : [0, 3, 6]) {
          v.fromArray(other.pos, i + o).applyMatrix4(matrix);
          this.pos.push(v.x, v.y, v.z);
          v.fromArray(other.normal, i + o).applyMatrix3(nm).normalize();
          this.normal.push(v.x, v.y, v.z);
        }
      }
      if (flip) {
        for (let i = 0; i < other.uv.length; i += 6) {
          const t = other.uv;
          this.uv.push(t[i], t[i + 1], t[i + 4], t[i + 5], t[i + 2], t[i + 3]);
          const c = other.color.slice(i * 1.5, i * 1.5 + 9);
          for (const o of [0, 6, 3]) {
            this.color.push(c[o] * (k?.[0] ?? 1), c[o + 1] * (k?.[1] ?? 1), c[o + 2] * (k?.[2] ?? 1));
          }
        }
        return this;
      }
    }
    push(this.uv, other.uv);
    if (!k) push(this.color, other.color);
    else other.color.forEach((c, i) => this.color.push(c * k[i % 3]));
    return this;
  }

  /** Зеркальная копия относительно плоскости x = 0. */
  mirrored(): Model {
    return new Model(this.plain).merge(this, new THREE.Matrix4().makeScale(-1, 1, 1));
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.color, 3));
    return g;
  }
}

export type Face = "top" | "bottom" | "front" | "back" | "left" | "right";

/** push(...большой массив) переполняет стек, поэтому по одному. */
function push(to: number[], from: readonly number[]): void {
  for (let i = 0; i < from.length; i++) to.push(from[i]);
}

/** Поставить предмет на землю симуляции: x, y — координаты карты, angle — против часовой стрелки. */
export function placed(x: number, y: number, angle = 0, h = 0, scale = 1): THREE.Matrix4 {
  return new THREE.Matrix4()
    .makeRotationY(angle)
    .scale(new THREE.Vector3(scale, scale, scale))
    .setPosition(x, h, -y);
}
