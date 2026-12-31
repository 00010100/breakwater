import * as THREE from "three";
import { seeded } from "../ai/random";
import { Model, type Tint, type V3 } from "./shapes";
import type { PortAtlas } from "./textures";

// Предметы порта. Каждый стоит в начале координат: x вдоль длинной стороны,
// y вверх. На карту их ставит portWorld.

export const PORT_COLORS = {
  containers: [0xb8472c, 0xb8472c, 0x3a6f94, 0x3f8f8c, 0xa9b0b2, 0xc4573a, 0x2f5f86, 0xd7a43a],
  crane: 0xf2b01c,
  craneDark: 0x3b4047,
  concrete: 0xc9bfb0,
  steel: 0x6b7178,
  dark: 0x33373d,
  barrier: 0xf0642a,
  white: 0xf1ede4,
  rope: 0xb79a6c,
  bollard: 0xe9a917,
};

/** Высота палубы над ватерлинией. */
const DECK = 4.4;
const CONTAINER = { length: 12.2, height: 2.6, width: 2.44 };

/** Тот же цвет темнее: второй оттенок в ряду контейнеров и рёбра внутри корпуса. */
const shaded = (hex: number): number =>
  [16, 8, 0].reduce((sum, bit) => sum + (Math.round(((hex >> bit) & 255) * 0.78) << bit), 0);

export class PortKit {
  readonly atlas: PortAtlas;

  constructor(atlas: PortAtlas) {
    this.atlas = atlas;
  }

  model(): Model {
    return new Model(this.atlas.plain);
  }

  /** Контейнер на высоте level этажей. half — двадцатифутовый. */
  container(tint: Tint, level = 0, variant = 0, half = false): Model {
    const { atlas } = this;
    const { height: h, width: w } = CONTAINER;
    const l = half ? 6.06 : CONTAINER.length;
    const side = { ...atlas.side[variant % atlas.side.length] };
    const roof = { ...atlas.roof };
    if (half) {
      side.u1 = (side.u0 + side.u1) / 2;
      roof.u1 = (roof.u0 + roof.u1) / 2;
    }
    return this.model().box(l, h, w, tint, [0, h * (level + 0.5), 0], 0, {
      top: roof,
      front: side,
      back: side,
      left: atlas.doors,
      right: atlas.doors,
      bottom: null,
    });
  }

  /**
   * Площадка контейнеров: cols вдоль x, rows поперёк, до levels этажей.
   * Один и тот же seed всегда даёт одну и ту же площадку. С hue почти все
   * контейнеры этого цвета: по нему узнают участок трассы.
   */
  yard(cols: number, rows: number, levels: number, seed: number, hue?: number): Model {
    const random = seeded(seed);
    const palette = hue === undefined ? PORT_COLORS.containers : [hue, hue, hue, hue, hue, shaded(hue), shaded(hue), PORT_COLORS.containers[4]];
    const out = this.model();
    const stepX = CONTAINER.length + 0.5;
    const stepZ = CONTAINER.width + 0.35;
    const m = new THREE.Matrix4();
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        if (rows * cols > 2 && random() < 0.12) continue;
        const height = 1 + Math.floor(random() * levels * 0.999);
        for (let level = 0; level < height; level++) {
          const tint = palette[Math.floor(random() * palette.length)];
          const x = (c - (cols - 1) / 2) * stepX;
          const z = (r - (rows - 1) / 2) * stepZ;
          const pair = random() < 0.22;
          const turn = random() < 0.5 ? Math.PI : 0;
          for (const dx of pair ? [-3.07, 3.07] : [0]) {
            const shade = pair ? palette[Math.floor(random() * palette.length)] : tint;
            m.makeRotationY(turn).setPosition(x + dx, 0, z);
            out.merge(this.container(shade, level, Math.floor(random() * 3), pair), m);
          }
        }
      }
    }
    return out;
  }

  /** Решётчатая балка: два пояса и раскосы. */
  private truss(out: Model, a: V3, b: V3, height: number, size: number, tint: Tint, bays: number): void {
    const at = (t: number, up: number): V3 => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t + up,
      a[2] + (b[2] - a[2]) * t,
    ];
    out.beam(at(0, 0), at(1, 0), size, size, tint);
    out.beam(at(0, height), at(1, height), size, size, tint);
    for (let i = 0; i <= bays; i++) {
      out.beam(at(i / bays, 0), at(i / bays, height), size * 0.7, size * 0.7, tint);
      if (i < bays) out.beam(at(i / bays, i % 2 ? height : 0), at((i + 1) / bays, i % 2 ? 0 : height), size * 0.6, size * 0.6, tint);
    }
  }

  /** Козловой кран: стоит над рядами контейнеров. */
  gantryCrane(span = 20, number = 1, depth = 9, height = 10): Model {
    const { crane, craneDark, concrete } = PORT_COLORS;
    const out = this.model();
    for (const x of [-span / 2, span / 2]) {
      for (const z of [-depth / 2, depth / 2]) {
        out.box(2.2, 0.9, 2.2, concrete, [x, 0.45, z], 0.15);
        out.box(1.5, 0.7, 1.5, craneDark, [x, 1.2, z], 0.12);
        out.beam([x, 1.4, z], [x * 0.94, height, z * 0.72], 0.8, 0.8, crane, 0.08);
      }
      const k = x * 0.97;
      out.beam([k, height * 0.46, -depth * 0.44], [k, height * 0.46, depth * 0.44], 0.5, 0.6, crane);
      out.beam([x, 1.6, -depth / 2], [k, height * 0.46, depth * 0.42], 0.35, 0.35, crane);
      out.beam([x, 1.6, depth / 2], [k, height * 0.46, -depth * 0.42], 0.35, 0.35, crane);
      out.beam([x * 0.94, height, -depth * 0.4], [x * 0.94, height, depth * 0.4], 0.8, 0.9, crane);
    }
    for (const z of [-1.5, 1.5]) {
      out.box(span + 7, 1.1, 0.7, crane, [0, height + 0.6, z], 0.06);
      for (let x = -span / 2; x <= span / 2; x += 4) out.beam([x, height + 1.2, z], [x, height + 2, z], 0.08, 0.08, craneDark);
      out.beam([-span / 2 - 3, height + 2, z], [span / 2 + 3, height + 2, z], 0.08, 0.08, craneDark);
    }
    for (let x = -span / 2; x <= span / 2; x += 4) out.box(0.3, 0.3, 3, craneDark, [x, height + 0.4, 0]);
    // Тележка с кабиной и спущенный контейнер.
    out.box(3.2, 1.2, 4.2, crane, [2, height + 1.7, 0], 0.12);
    out.box(1.6, 1.5, 1.5, PORT_COLORS.white, [2.4, height - 0.7, 2.6], 0.1);
    out.box(1.62, 0.6, 1.1, 0x23384a, [2.4, height - 0.55, 2.8]);
    for (const x of [-2.5, 2.5]) for (const z of [-0.7, 0.7]) out.beam([2 + x * 0.4, height + 1, z], [2 + x, 6.9, z], 0.07, 0.07, craneDark);
    out.box(6.2, 0.35, 2.4, crane, [2, 6.8, 0]);
    for (const x of [-1, 1]) this.plate(out, number, [x * (span * 0.485 + 0.34), height * 0.46 + 2.2, 0], "x");
    this.plate(out, number, [2, height + 2.34, 0], "y");
    return out;
  }

  /** Причальный кран: портал на причале, стрела уходит над водой к -z. */
  quayCrane(reach = 24, number = 1, height = 13): Model {
    const { crane, craneDark, concrete, white } = PORT_COLORS;
    const out = this.model();
    const w = 9;
    const d = 5;
    for (const x of [-w / 2, w / 2]) {
      for (const z of [-d / 2, d / 2]) {
        out.box(1.8, 0.7, 1.4, concrete, [x, 0.35, z], 0.1);
        out.box(1.5, 0.7, 0.9, craneDark, [x, 1, z], 0.1);
        out.beam([x, 1.2, z], [x * 0.86, height, z], 0.75, 0.75, crane, 0.06);
      }
      out.beam([x * 0.93, height * 0.45, -d / 2], [x * 0.93, height * 0.45, d / 2], 0.6, 0.6, crane);
      out.beam([x, 1.5, d / 2], [x * 0.93, height * 0.45, -d / 2], 0.32, 0.32, crane);
      out.beam([x * 0.86, height, -d / 2], [x * 0.86, height, d / 2], 0.8, 0.9, crane);
    }
    for (const z of [-d / 2, d / 2]) {
      out.beam([-w * 0.465, height * 0.45, z], [w * 0.465, height * 0.45, z], 0.5, 0.6, crane);
      out.beam([-w * 0.43, height, z], [w * 0.43, height, z], 0.8, 0.8, crane);
    }
    const top = height + 7;
    for (const x of [-1.6, 1.6]) {
      this.truss(out, [x, height + 0.5, d / 2], [x, height + 0.5, -reach], 1.5, 0.35, crane, 10);
      out.beam([x * 2, height, d / 2 - 1], [0, top, 0], 0.4, 0.4, crane);
      out.beam([x * 2, height, -d / 2], [0, top, 0], 0.4, 0.4, crane);
      out.beam([0, top, 0], [x, height + 2, -reach * 0.62], 0.16, 0.16, craneDark);
      out.beam([0, top, 0], [x, height + 2, -reach * 0.96], 0.16, 0.16, craneDark);
    }
    for (let z = d / 2; z > -reach; z -= 3.2) out.box(3.2, 0.25, 0.3, crane, [0, height + 0.5, z]);
    // Машинный зал со стороны воды: над дорогой он закрывал бы машины.
    out.box(4.6, 2.4, 3.4, white, [0, height + 3.2, -d / 2 - 3.4], 0.12);
    out.box(2.2, 0.8, 2.6, craneDark, [0, height + 0.2, -reach * 0.5], 0.08);
    out.box(1.5, 1.6, 1.4, white, [1.9, height - 1, -reach * 0.5], 0.08);
    for (const x of [-1, 1]) out.beam([x, height, -reach * 0.5], [x * 2, 9.2, -reach * 0.5], 0.07, 0.07, craneDark);
    out.box(6.2, 0.3, 2.3, crane, [0, 9.1, -reach * 0.5]);
    for (const x of [-1, 1]) this.plate(out, number, [x * (w * 0.465 + 0.36), height * 0.45 + 2.1, 0], "x");
    this.plate(out, number, [0, height + 4.44, -d / 2 - 3.4], "y");
    return out;
  }

  /** Табличка с номером 2 × 3,2 м. facing — вдоль какой оси смотрит: по x и z в обе стороны, по y вверх. */
  private plate(out: Model, number: number, at: V3, facing: "x" | "y" | "z"): void {
    const face = this.atlas.plate[(number - 1) % this.atlas.plate.length];
    if (facing === "z") out.box(2, 3.2, 0.14, 0xffffff, at, 0, { front: face, back: face });
    else if (facing === "x") out.box(0.14, 3.2, 2, 0xffffff, at, 0, { left: face, right: face });
    else out.box(2, 0.1, 3.2, 0xffffff, at, 0, { top: face });
  }

  /** Блок корпуса на кильблоках: днище, скулы, борта, внутри шпангоуты, снаружи сварные швы. */
  hullBlock(length: number, beam: number, height: number, tint: Tint, number: number): Model {
    const { dark } = PORT_COLORS;
    const out = this.model();
    const X = length / 2;
    const Z = beam / 2;
    const keel = 1.1;
    const top = keel + height;
    const ribs = shaded(typeof tint === "number" ? tint : 0x9aa3a6);
    // Сечение: от верха одного борта через днище к верху другого, [z, y].
    const section = (thick: number): [number, number][] => {
      const z = Z - thick;
      const y = keel + thick;
      return [[-z, top], [-z, y + 1.4], [1.4 - z, y], [z - 1.4, y], [z, y + 1.4], [z, top]];
    };
    const outer = section(0);
    const inner = section(0.34);
    for (let i = 0; i + 1 < outer.length; i++) {
      const [a, b, c, d] = [outer[i], outer[i + 1], inner[i], inner[i + 1]];
      out.quad([X, a[1], a[0]], [X, b[1], b[0]], [-X, b[1], b[0]], [-X, a[1], a[0]], tint);
      out.quad([-X, c[1], c[0]], [-X, d[1], d[0]], [X, d[1], d[0]], [X, c[1], c[0]], ribs);
      out.quad([X, a[1], a[0]], [X, c[1], c[0]], [X, d[1], d[0]], [X, b[1], b[0]], ribs);
      out.quad([-X, b[1], b[0]], [-X, d[1], d[0]], [-X, c[1], c[0]], [-X, a[1], a[0]], ribs);
    }
    for (let x = -X + 1.4; x < X - 1; x += 2.3) {
      out.box(0.14, 0.9, beam - 3.4, ribs, [x, keel + 0.75, 0]);
      for (const s of [-1, 1]) out.box(0.14, height - 1.6, 0.7, ribs, [x, keel + 0.8 + height / 2, s * (Z - 0.66)]);
    }
    out.box(0.2, height - 0.9, beam - 1, tint, [X * 0.24, keel + 0.35 + height / 2, 0]);
    for (const s of [-1, 1]) {
      out.box(length, 0.16, 1.7, tint, [0, top - 0.05, s * (Z - 0.85)]);
      // Швы между листами светлее краски.
      for (let x = -X + length / 6; x < X - 1; x += length / 3) out.box(0.16, height - 1.6, 0.05, 0xd8cdbb, [x, keel + 0.8 + height / 2, s * (Z + 0.01)]);
      out.box(length, 0.16, 0.05, 0xd8cdbb, [0, keel + height * 0.62, s * (Z + 0.01)]);
      for (let x = -X + 2; x < X; x += 4.4) out.beam([x, 0, s * (Z + 1.5)], [x, keel + height * 0.5, s * (Z - 0.05)], 0.28, 0.28, 0x8a7350);
    }
    for (const s of [-1, 1]) this.plate(out, number, [s * X * 0.5, keel + height * 0.62, s * (Z + 0.04)], "z");
    for (let x = -X + 1.6; x < X; x += 3.6) for (const z of [-0.45, 0.45]) out.box(1.3, keel, 1.8, 0x6b5a44, [x, keel / 2, z * beam], 0.06);
    out.box(1.1, 0.9, 0.7, dark, [X * 0.7, 0.45, Z + 2.4], 0.08);
    return out;
  }

  /** Склад: гофрированные стены, ворота, номер, вентиляция на крыше. */
  warehouse(length: number, width: number, height: number, tint: Tint, number = 0): Model {
    const { atlas } = this;
    const out = this.model();
    const { dark, concrete, steel } = PORT_COLORS;
    const X = length / 2;
    const Z = width / 2;
    const ridge = height + width * 0.12;
    out.box(length + 0.5, 0.6, width + 0.5, concrete, [0, 0.3, 0], 0.08);
    const wall = (a: V3, b: V3, c: V3, d: V3, share: number) => {
      const r = atlas.wall;
      out.quad(a, b, c, d, tint, { ...r, u1: r.u0 + (r.u1 - r.u0) * share });
    };
    // Длинные стены делим на пролёты: рисунок не растягивается.
    const bays = Math.max(1, Math.round(length / 13));
    for (let i = 0; i < bays; i++) {
      const x0 = -X + (length * i) / bays;
      const x1 = -X + (length * (i + 1)) / bays;
      wall([x0, 0.6, Z], [x1, 0.6, Z], [x1, height, Z], [x0, height, Z], 1);
      wall([x1, 0.6, -Z], [x0, 0.6, -Z], [x0, height, -Z], [x1, height, -Z], 1);
      for (const s of [-1, 1]) {
        const mid = (x0 + x1) / 2;
        // Ворота с косыми полосами по бокам, как на концепте.
        const z = s * (Z + 0.06);
        const put = (cx: number, w: number, y0: number, y1: number, region: typeof atlas.shutter, color: Tint) => {
          const l = cx - (w / 2) * s;
          const r = cx + (w / 2) * s;
          out.quad([l, y0, z], [r, y0, z], [r, y1, z], [l, y1, z], color, region);
        };
        put(mid, 4.2, 0.6, 4.2, atlas.shutter, 0x9aa1a8);
        out.box(4.9, 0.35, 0.3, dark, [mid, 4.35, z]);
        for (const e of [-1, 1]) {
          const h = atlas.hazard;
          put(mid + e * 2.9, 1.1, 0.6, 3.4, { ...h, u1: h.u0 + (h.u1 - h.u0) * 0.25 }, 0xffffff);
        }
        if (i === 0) put(-s * (X - 2.4), 3, 1.6, 4.6, atlas.number[number % atlas.number.length], tint);
      }
    }
    for (const s of [-1, 1]) {
      const x = s * X;
      wall([x, 0.6, Z * s], [x, 0.6, -Z * s], [x, height, -Z * s], [x, height, Z * s], 0.8);
      const f: [V3, V3, V3] = [[x, height, Z * s], [x, height, -Z * s], [x, ridge, 0]];
      out.tri(...f, tint);
    }
    // Двускатная крыша со свесом.
    const e = 0.6;
    const slope = (ridge - height) / Z;
    const low = height - slope * e;
    for (let i = 0; i < bays; i++) {
      const x0 = -X - e + ((length + e * 2) * i) / bays;
      const x1 = -X - e + ((length + e * 2) * (i + 1)) / bays;
      out.quad([x0, low, Z + e], [x1, low, Z + e], [x1, ridge, 0], [x0, ridge, 0], 0x8f979d, atlas.roof);
      out.quad([x1, low, -Z - e], [x0, low, -Z - e], [x0, ridge, 0], [x1, ridge, 0], 0x8f979d, atlas.roof);
      const mx = (x0 + x1) / 2;
      out.box(1.6, 1, 1.6, steel, [mx, height + (ridge - height) * 0.55 + 0.5, Z * 0.45], 0.1);
      out.cylinder(0.45, 0.45, 0.9, 10, dark, [mx + 3, ridge + 0.3, 0]);
      out.cylinder(0.7, 0.3, 0.35, 10, steel, [mx + 3, ridge + 0.9, 0]);
    }
    for (const s of [-1, 1]) out.box(length + e * 2, 0.3, 0.25, dark, [0, low, s * (Z + e)]);
    return out;
  }

  /** Корпус судна с надстройкой, палуба пустая. Нос к +x, ватерлиния на y = 0. */
  private hull(length: number, beam: number, hull: Tint, seed = 0): Model {
    const out = this.model();
    const { white, crane } = PORT_COLORS;
    const deck = DECK;
    const X = length / 2;
    const B = beam / 2;
    // Обводы: половина ширины по длине на палубе и у воды.
    const stations = [-1, -0.97, -0.8, -0.3, 0.3, 0.62, 0.78, 0.9, 1];
    const wide = [0.72, 0.86, 1, 1, 1, 0.96, 0.74, 0.42, 0.03];
    const low = [0.55, 0.7, 0.96, 1, 1, 0.84, 0.52, 0.2, 0.01];
    const lift = [0.4, 0.4, 0, 0, 0, 0.1, 0.5, 1, 1.5];
    const row = (i: number, k: number): V3[] => {
      const x = X * stations[i];
      const top = deck + lift[i];
      const w = B * wide[i];
      const b = B * low[i];
      const at = (y: number): number => b + (w - b) * (y / top);
      const ys = [-1.5, 0.9, 1.25, top, top + 0.9];
      return [[x, ys[k], k === 0 ? b : at(Math.min(ys[k], top))]];
    };
    for (let i = 0; i + 1 < stations.length; i++) {
      for (let k = 0; k < 4; k++) {
        const tint: Tint = k === 0 ? 0x9c3324 : k === 1 ? white : hull;
        const [a] = row(i, k);
        const [b] = row(i + 1, k);
        const [c] = row(i + 1, k + 1);
        const [d] = row(i, k + 1);
        out.quad(a, b, c, d, tint);
        const m = (p: V3): V3 => [p[0], p[1], -p[2]];
        out.quad(m(b), m(a), m(d), m(c), tint);
        // Внутренняя сторона фальшборта.
        if (k === 3) {
          out.quad(b, a, d, c, 0x8a3a2c);
          out.quad(m(a), m(b), m(c), m(d), 0x8a3a2c);
        }
      }
      const [a] = row(i, 3);
      const [b] = row(i + 1, 3);
      out.quad([a[0], a[1], a[2]], [b[0], b[1], b[2]], [b[0], b[1], -b[2]], [a[0], a[1], -a[2]], 0x7d4a3a);
    }
    const [s0] = row(0, 0);
    const [s1] = row(0, 4);
    out.quad([s0[0], s0[1], -s0[2]], s0, s1, [s1[0], s1[1], -s1[2]], hull);

    // Надстройка на корме.
    const { atlas } = this;
    const hx = -X * 0.78;
    const storey = 2.5;
    for (let i = 0; i < 4; i++) {
      const w = i === 3 ? beam * 0.94 : beam * (0.74 - i * 0.05);
      const l = 7.4 - i * 0.9;
      const face = { ...atlas.windows, v0: atlas.windows.v0, v1: atlas.windows.v0 + (atlas.windows.v1 - atlas.windows.v0) / 3 };
      out.box(l, storey, w, white, [hx, deck + storey * (i + 0.5), 0], 0, { left: face, right: face, front: face, back: face });
      out.box(l + 0.7, 0.14, w + 0.7, 0xd9d3c6, [hx, deck + storey * (i + 1), 0]);
    }
    out.cylinder(1.2, 1, 3.4, 10, hull, [hx - 1.4, deck + 11.4, 0]);
    out.cylinder(1.06, 1.02, 0.6, 10, crane, [hx - 1.4, deck + 12.4, 0]);
    out.beam([hx + 1.6, deck + 10, 0], [hx + 1.6, deck + 14.6, 0], 0.2, 0.2, white);
    out.beam([hx + 1.6, deck + 13, -1.6], [hx + 1.6, deck + 13, 1.6], 0.14, 0.14, white);
    if (seed > 0) {
      // В ремонте: пятна грунтовки на борту, люки и ящики на палубе.
      const random = seeded(seed);
      for (let i = 0; i < 9; i++) {
        const x = X * (random() * 1.1 - 0.7);
        const l = 3 + random() * 5;
        for (const s of [-1, 1]) out.box(l, 1 + random(), 0.06, i % 3 ? 0xb4552f : 0x9aa0a3, [x, 2.4 + random(), s * (B + 0.02)]);
      }
      for (let i = 0; i < 4; i++) out.box(9, 1.1, beam * 0.62, 0x5d6a70, [-X * 0.42 + i * 11, deck + 0.55, 0], 0.1);
    }
    return out;
  }

  /** Контейнеровоз. Нос к +x, ватерлиния на y = 0. */
  ship(length: number, beam: number, hull: Tint, seed: number): Model {
    const random = seeded(seed);
    const out = this.hull(length, beam, hull);
    const { dark, crane } = PORT_COLORS;
    const deck = DECK;
    const X = length / 2;
    const B = beam / 2;
    // Контейнеры поперёк палубы стоят рядами вдоль борта.
    const from = -X * 0.78 + 5.4;
    const step = CONTAINER.length + 1.1;
    const cols = Math.floor((X * 0.66 - from) / step);
    const rows = Math.floor((beam - 1.4) / (CONTAINER.width + 0.12));
    const m = new THREE.Matrix4();
    const palette = PORT_COLORS.containers;
    for (let c = 0; c < cols; c++) {
      const x = from + step * (c + 0.5);
      const tall = 1 + Math.floor(random() * 3);
      for (let r = 0; r < rows; r++) {
        const z = (r - (rows - 1) / 2) * (CONTAINER.width + 0.12);
        const height = Math.max(1, tall - (random() < 0.4 ? 1 : 0));
        for (let level = 0; level < height; level++) {
          m.makeTranslation(x, deck, z);
          out.merge(this.container(palette[Math.floor(random() * palette.length)], level, Math.floor(random() * 3)), m);
        }
      }
      for (const s of [-1, 1]) out.beam([x + step / 2, deck, s * (B - 0.5)], [x + step / 2, deck + 6.4, s * (B - 0.5)], 0.3, 0.3, dark);
    }
    // Мачта и лебёдки на баке.
    out.beam([X * 0.8, deck, 0], [X * 0.8, deck + 6, 0], 0.35, 0.35, crane);
    for (const s of [-1, 1]) out.cylinder(0.5, 0.5, 1.4, 8, crane, [X * 0.74, deck + 0.8, s * 1.8], "z");
    return out;
  }

  /** Сухой док: стены уступами, дно, ворота на торце и судно на кильблоках. Верх на y = 0. */
  basin(length: number, width: number, depth: number, ship: { length: number; beam: number; color: number; seed: number } | null): Model {
    const { concrete, dark, crane, steel } = PORT_COLORS;
    const out = this.model();
    const X = length / 2;
    const Z = width / 2;
    const D = -depth;
    const steps = 3;
    const tread = 1.1;
    // Стены уступами: у каждого уступа своя подступь и полка.
    for (let i = 0; i < steps; i++) {
      const y0 = (D * (i + 1)) / steps;
      const y1 = (D * i) / steps;
      const x = X - i * tread * 0.4;
      const z = Z - i * tread;
      const wall = i % 2 ? 0x9d9486 : 0xaba191;
      out.quad([-x, y0, -z], [x, y0, -z], [x, y1, -z], [-x, y1, -z], wall);
      out.quad([x, y0, z], [-x, y0, z], [-x, y1, z], [x, y1, z], wall);
      out.quad([-x, y0, z], [-x, y0, -z], [-x, y1, -z], [-x, y1, z], wall);
      out.quad([x, y0, -z], [x, y0, z], [x, y1, z], [x, y1, -z], wall);
      if (i + 1 === steps) continue;
      const nx = x - tread * 0.4;
      const nz = z - tread;
      out.quad([-x, y0, -nz], [x, y0, -nz], [x, y0, -z], [-x, y0, -z], concrete);
      out.quad([-x, y0, z], [x, y0, z], [x, y0, nz], [-x, y0, nz], concrete);
      out.quad([-x, y0, z], [-nx, y0, z], [-nx, y0, -z], [-x, y0, -z], concrete);
      out.quad([nx, y0, z], [x, y0, z], [x, y0, -z], [nx, y0, -z], concrete);
    }
    const fx = X - (steps - 1) * tread * 0.4;
    const fz = Z - (steps - 1) * tread;
    for (let x = -fx; x < fx - 0.1; x += 12) {
      const to = Math.min(fx, x + 12);
      out.quad([x, D, fz], [to, D, fz], [to, D, -fz], [x, D, -fz], 0x7f786d);
    }
    // Бортик, перила и жёлтая кромка по краю.
    for (const s of [-1, 1]) {
      out.box(length + 1.6, 0.28, 0.8, 0xe0a61e, [0, 0.14, s * (Z + 0.4)], 0.04);
      out.box(0.8, 0.28, width + 0.2, 0xe0a61e, [s * (X + 0.4), 0.14, 0], 0.04);
      for (let x = -X; x <= X + 0.1; x += length / Math.round(length / 5)) out.box(0.1, 1.1, 0.1, steel, [x, 0.8, s * (Z + 0.4)]);
      out.box(length, 0.07, 0.07, steel, [0, 1.32, s * (Z + 0.4)]).box(length, 0.05, 0.05, steel, [0, 0.86, s * (Z + 0.4)]);
      // Трап вниз.
      out.beam([s * X * 0.8, 0.1, -s * (Z - 0.3)], [s * X * 0.55, D, -s * (fz - 0.5)], 0.9, 0.14, crane);
    }
    // Ворота дока с рёбрами.
    out.box(1.1, depth, width - 1.4, 0x3f6f73, [X - 0.7, D / 2, 0]);
    for (let z = -Z + 1.6; z < Z - 1; z += 2.4) out.box(0.4, depth - 0.4, 0.3, 0x2f5559, [X - 1.4, D / 2, z]);
    if (!ship) {
      for (let x = -X * 0.7; x < X * 0.7; x += 4) out.box(1.2, 0.9, 1.6, 0x6b5a44, [x, D + 0.45, 0], 0.05);
      return out;
    }
    const keel = 1.4;
    for (let x = -ship.length * 0.42; x < ship.length * 0.36; x += 4.6) {
      out.box(1.3, keel, 2, 0x6b5a44, [x, D + keel / 2, 0], 0.05);
      for (const s of [-1, 1]) out.beam([x, D + 0.2, s * (fz - 0.4)], [x, D + 4.4, s * (ship.beam / 2 - 0.3)], 0.3, 0.3, 0x8a7350);
    }
    // Корпус стоит на блоках: ватерлиния выше дна на осадку.
    out.merge(this.hull(ship.length, ship.beam, ship.color, ship.seed), new THREE.Matrix4().makeTranslation(-2, D + keel + 1.5, 0));
    for (const s of [-1, 1]) {
      // Леса вдоль борта.
      for (let x = -ship.length * 0.3; x < ship.length * 0.3; x += 3.2) out.beam([x, D, s * (ship.beam / 2 + 1)], [x, D + 7.6, s * (ship.beam / 2 + 1)], 0.12, 0.12, dark);
      for (const y of [2.6, 5, 7.4]) out.box(ship.length * 0.6, 0.1, 0.9, 0xb08a55, [0, D + y, s * (ship.beam / 2 + 1)]);
    }
    return out;
  }

  /** Мачта освещения на бетонном тумбе. */
  mast(height = 11): Model {
    const { steel, concrete, dark } = PORT_COLORS;
    const out = this.model().box(1.3, 0.8, 1.3, concrete, [0, 0.4, 0], 0.12);
    out.cylinder(0.17, 0.1, height, 7, steel, [0, height / 2 + 0.6, 0]);
    out.box(2.4, 0.16, 0.16, steel, [0, height + 0.6, 0]);
    for (const x of [-0.9, 0, 0.9]) out.box(0.62, 0.34, 0.42, dark, [x, height + 0.36, 0.18], 0.05).box(0.5, 0.05, 0.32, [2.2, 2.1, 1.7], [x, height + 0.17, 0.2]);
    return out;
  }

  bollard(): Model {
    const { bollard, dark, concrete } = PORT_COLORS;
    return this.model()
      .box(1.5, 0.3, 1.5, concrete, [0, 0.15, 0], 0.08)
      .cylinder(0.34, 0.3, 0.75, 10, bollard, [0, 0.62, 0])
      .cylinder(0.5, 0.5, 0.26, 10, bollard, [0, 1.08, 0])
      .cylinder(0.36, 0.36, 0.06, 10, dark, [0, 0.42, 0]);
  }

  /** Барабаны с кабелем, мешки на поддоне и бочки. */
  stuff(seed: number): Model {
    const random = seeded(seed);
    const out = this.model();
    const wood = 0xa9845a;
    const cable = [0x2b2f36, 0x3a6f94, 0xb8472c][Math.floor(random() * 3)];
    const drum = (r: number, x: number, z: number) => {
      out.cylinder(r * 0.72, r * 0.72, 0.9, 12, cable, [x, r, z], "z");
      for (const s of [-1, 1]) out.cylinder(r, r, 0.12, 14, wood, [x, r, z + s * 0.5], "z").cylinder(0.2, 0.2, 0.06, 8, PORT_COLORS.dark, [x, r, z + s * 0.58], "z");
    };
    drum(1.05, -1.2, 0.1);
    if (random() < 0.7) drum(0.8, 0.8, 0.7);
    out.box(1.7, 0.16, 1.3, wood, [0.4, 0.08, -1.4]);
    for (let i = 0; i < 5; i++) out.box(0.78, 0.26, 0.56, 0xd9cdb4, [i % 2 ? 0.82 : -0.02, 0.29 + Math.floor(i / 2) * 0.24, -1.4 + (i % 3) * 0.12 - 0.1], 0.1);
    for (let i = 0; i < 3; i++) {
      const x = 2.3 + (i % 2) * 0.8;
      const z = -0.6 + i * 0.7;
      const tint = [0x3a6f94, 0xe9a917, 0xb8472c][Math.floor(random() * 3)];
      out.cylinder(0.36, 0.36, 1.05, 10, tint, [x, 0.53, z]).cylinder(0.38, 0.38, 0.07, 10, PORT_COLORS.dark, [x, 0.7, z]);
    }
    return out;
  }

  /** Щит со стрелками на внешней стороне поворота. Стрелки смотрят на −x. */
  chevron(): Model {
    const { steel } = PORT_COLORS;
    const out = this.model();
    for (const x of [-1.1, 1.1]) out.box(0.14, 1.5, 0.14, steel, [x, 0.75, -0.08]);
    out.box(3, 1, 0.12, 0x2a2d31, [0, 1.15, 0], 0.02);
    for (const x of [-1, 0, 1]) {
      const z = 0.08;
      out.quad([x + 0.02, 0.75, z], [x + 0.36, 0.75, z], [x + 0.02, 1.15, z], [x - 0.32, 1.15, z], 0xf0b21f);
      out.quad([x - 0.32, 1.15, z], [x + 0.02, 1.15, z], [x + 0.36, 1.55, z], [x + 0.02, 1.55, z], 0xf0b21f);
    }
    return out;
  }

  /** Тягач с контейнером на прицепе. Кабина к +x. */
  truck(cab: Tint, load: Tint): Model {
    const { dark, steel } = PORT_COLORS;
    const out = this.model();
    out.box(12.6, 0.3, 2.2, dark, [-1.6, 1.05, 0]);
    out.merge(this.container(load, 0, 1), new THREE.Matrix4().makeTranslation(-1.8, 1.2, 0));
    out.box(2.3, 2.3, 2.4, cab, [6.2, 1.95, 0], 0.2);
    out.box(0.2, 0.9, 2, 0x1f3342, [7.36, 2.4, 0]);
    out.box(1.3, 0.8, 2.44, 0x1f3342, [6.4, 2.45, 0]);
    out.box(0.3, 0.5, 2.4, steel, [7.4, 0.95, 0], 0.08);
    for (const x of [-7, -5.7, 3.9, 6.4]) {
      for (const z of [-1, 1]) out.cylinder(0.52, 0.52, 0.4, 10, 0x1d1f22, [x, 0.52, z], "z").cylinder(0.26, 0.26, 0.44, 8, steel, [x, 0.52, z], "z");
    }
    return out;
  }

  /** Вилочный погрузчик. */
  forklift(): Model {
    const { crane, dark, steel } = PORT_COLORS;
    const out = this.model();
    out.box(2.2, 0.9, 1.3, crane, [0, 0.95, 0], 0.15).box(0.7, 0.8, 1.25, dark, [-0.95, 1.2, 0], 0.15);
    for (const x of [-0.75, 0.75]) for (const z of [-0.6, 0.6]) out.cylinder(0.4, 0.4, 0.34, 10, 0x1d1f22, [x, 0.4, z], "z");
    for (const x of [-0.7, 0.7]) for (const z of [-0.55, 0.55]) out.beam([x, 1.4, z], [x * 0.8, 2.5, z], 0.09, 0.09, dark);
    out.box(1.4, 0.1, 1.25, dark, [0, 2.52, 0]);
    for (const z of [-0.35, 0.35]) out.beam([1.3, 0.2, z], [1.3, 2.8, z], 0.14, 0.14, steel).box(1.2, 0.07, 0.16, steel, [1.9, 0.18, z]);
    return out;
  }

  /** Маяк на конце волнореза. */
  lighthouse(): Model {
    const { concrete, white, dark } = PORT_COLORS;
    const red = 0xc23a26;
    const out = this.model().cylinder(3.2, 2.9, 1.2, 12, concrete, [0, 0.6, 0], "y", false);
    const r = (h: number) => 1.7 - h * 0.07;
    for (let i = 0; i < 5; i++) out.cylinder(r(i * 2), r(i * 2 + 2), 2, 12, i % 2 ? white : red, [0, 2.2 + i * 2, 0]);
    out.cylinder(1.6, 1.6, 0.25, 12, dark, [0, 11.4, 0]);
    out.cylinder(0.8, 0.8, 1.5, 8, [1.6, 1.5, 1.1], [0, 12.2, 0]);
    out.cylinder(1.1, 0.1, 0.9, 12, red, [0, 13.4, 0]);
    return out;
  }

  /** Тетрапод: четыре ноги, из них сложен волнорез. */
  tetrapod(): Model {
    const out = this.model();
    const tint = PORT_COLORS.concrete;
    const legs: V3[] = [[0, 1.5, 0], [1.4, -0.5, 0], [-0.7, -0.5, 1.2], [-0.7, -0.5, -1.2]];
    for (const [x, y, z] of legs) {
      const g = new THREE.CylinderGeometry(0.34, 0.56, 1.6, 7).translate(0, 0.8, 0);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(x, y, z).normalize());
      out.geometry(g.applyQuaternion(q), tint);
    }
    return out;
  }

  /** Пластиковый барьер вдоль x: оранжевый с белыми косыми полосами. */
  plasticBarrier(length = 2.7): Model {
    const { barrier, white } = PORT_COLORS;
    const out = this.model();
    const h = 0.95;
    const l = length / 2;
    const profile = (x: number, k: number): V3[] => [
      [x * k, 0, 0.3],
      [x * k, 0.28, 0.28],
      [x, 0.42, 0.18],
      [x * k, h, 0.14],
      [x * k, h, -0.14],
      [x, 0.42, -0.18],
      [x * k, 0.28, -0.28],
      [x * k, 0, -0.3],
    ];
    out.loft([profile(l, 1), profile(-l, 1)], barrier, true, false);
    // Белые полосы чуть выше поверхности.
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const x = (i - 1) * length * 0.27;
        const z0 = s * 0.182;
        const z1 = s * 0.152;
        const y0 = 0.5;
        const y1 = 0.88;
        const q: [V3, V3, V3, V3] = [[x - 0.2, y0, z0], [x + 0.1, y0, z0], [x + 0.3, y1, z1], [x, y1, z1]];
        if (s > 0) out.quad(...q, white);
        else out.quad(q[1], q[0], q[3], q[2], white);
      }
    }
    return out;
  }
}
