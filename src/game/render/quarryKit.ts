import * as THREE from "three";
import { seeded } from "../ai/random";
import { PORT_COLORS, type PortKit } from "./portKit";
import type { Model, Tint, V3 } from "./shapes";

// Предметы карьера. Как и в порту, собраны из простых форм: машины жёлтые,
// камень охристый и белый. Длинная сторона вдоль x, низ на y = 0.

const YELLOW = 0xf0ad1c;
const DARK = 0x2a2c30;
const STEEL = 0x7d858a;
const RUST = 0x9a5b38;
const GLASS: Tint = 0x31505c;

export const STONE = {
  white: 0xefe8d8,
  whiteDark: 0xcdc3ae,
  ochre: 0xc79a60,
  sand: 0xdcb988,
  brown: 0x9c7345,
} as const;

/** Угловатый валун: двадцатигранник со сбитыми вершинами. Радиус около метра. */
export function boulder(kit: PortKit, seed: number, tint: Tint): Model {
  const random = seeded(seed);
  const { position } = new THREE.IcosahedronGeometry(1, 0).attributes;
  const moved = new Map<string, V3>();
  const at = (i: number): V3 => {
    const p: V3 = [position.getX(i), position.getY(i), position.getZ(i)];
    const key = p.map((v) => v.toFixed(3)).join();
    let q = moved.get(key);
    if (!q) {
      const k = 0.78 + random() * 0.42;
      moved.set(key, (q = [p[0] * k * 1.12, Math.max(-0.35, p[1] * k * 0.82) + 0.32, p[2] * k]));
    }
    return q;
  };
  const out = kit.model();
  for (let i = 0; i < position.count; i += 3) out.tri(at(i), at(i + 1), at(i + 2), tint);
  return out;
}

/** Насыпь щебня или песка с неровным краем. */
export function heap(kit: PortKit, radius: number, tint: Tint, seed = 1): Model {
  const random = seeded(seed);
  const sides = 11;
  const height = radius * 0.62;
  const rings = [1, 0.62, 0.27].map((r, k) =>
    Array.from({ length: sides }, (_, i): V3 => {
      const a = ((i + (k % 2) / 2) / sides) * Math.PI * 2;
      const l = radius * r * (0.9 + random() * 0.2);
      return [Math.cos(a) * l, k === 0 ? -0.05 : height * (1 - r) * (0.92 + random() * 0.16), Math.sin(a) * l];
    }),
  );
  const out = kit.model();
  const top: V3 = [0, height, 0];
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    for (let k = 0; k < 2; k++) {
      out.tri(rings[k][i], rings[k + 1][i], rings[k][j], tint).tri(rings[k][j], rings[k + 1][i], rings[k + 1][j], tint);
    }
    out.tri(rings[2][i], top, rings[2][j], tint);
  }
  return out;
}

/** Штабель распиленных белых блоков. */
export function blocks(kit: PortKit, cols: number, rows: number, seed: number): Model {
  const random = seeded(seed);
  const out = kit.model();
  const [l, h, d] = [3.1, 1.5, 1.7];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const levels = 1 + Math.floor(random() * 2.6);
      for (let k = 0; k < levels; k++) {
        const x = (c - (cols - 1) / 2) * (l + 0.35) + (random() - 0.5) * 0.3;
        const z = (r - (rows - 1) / 2) * (d + 0.3) + (random() - 0.5) * 0.2;
        const tint = random() < 0.6 ? STONE.white : random() < 0.5 ? 0xe2d8c3 : STONE.whiteDark;
        out.box(l, h, d, tint, [x, h * (k + 0.5) + k * 0.06, z], 0.07);
      }
    }
  }
  return out;
}

/** Гусеничный экскаватор, ковш впереди. */
export function excavator(kit: PortKit): Model {
  const out = kit.model();
  for (const s of [-1, 1]) {
    out.box(4.5, 0.95, 0.75, DARK, [0, 0.5, s * 1.35], 0.32);
    for (let x = -1.7; x <= 1.7; x += 0.85) out.cylinder(0.3, 0.3, 0.8, 8, STEEL, [x, 0.42, s * 1.36], "z");
  }
  out.cylinder(1, 1, 0.35, 12, DARK, [0, 1.12, 0]);
  out.box(3.6, 1.3, 2.7, YELLOW, [-0.5, 1.95, 0], 0.12);
  out.box(1, 1.45, 2.75, DARK, [-2.4, 1.95, 0], 0.14);
  out.box(1.6, 0.5, 1.4, 0xd08f10, [-1.1, 2.8, 0.45], 0.08);
  // Кабина слева от стрелы.
  out.box(1.6, 1.7, 1.1, YELLOW, [0.75, 3, -0.8], 0.08);
  out.box(1.64, 0.95, 0.95, GLASS, [0.79, 3.2, -0.8]).box(1.3, 0.95, 1.14, GLASS, [0.8, 3.2, -0.8]);
  out.beam([1, 2.3, 0.35], [3.9, 5.1, 0.35], 0.5, 0.75, YELLOW, 0.05);
  out.beam([3.8, 5.2, 0.35], [6.1, 2.7, 0.35], 0.4, 0.55, YELLOW, 0.05);
  out.beam([1.6, 2.2, 0.35], [3.2, 4.1, 0.35], 0.2, 0.2, STEEL);
  out.beam([3, 5.2, 0.35], [4.9, 4.4, 0.35], 0.18, 0.18, STEEL);
  out.box(1.1, 1.2, 1.5, 0x5a5148, [6, 1.9, 0.35], 0.15);
  for (const z of [-0.5, 0, 0.5]) out.box(0.5, 0.14, 0.16, STEEL, [6.6, 1.35, 0.35 + z]);
  return out;
}

/** Карьерный самосвал. */
export function dumper(kit: PortKit, loaded: boolean): Model {
  const out = kit.model();
  for (const s of [-1, 1]) {
    for (const x of [2.3, -1, -2.9]) {
      out.cylinder(0.95, 0.95, 0.75, 14, 0x26282b, [x, 0.95, s * 1.45], "z").cylinder(0.45, 0.45, 0.8, 10, YELLOW, [x, 0.95, s * 1.46], "z");
    }
  }
  out.box(7.2, 0.5, 1.6, DARK, [-0.3, 1.35, 0], 0.05);
  out.box(1.9, 1.1, 3, YELLOW, [2.9, 1.9, 0], 0.12);
  out.box(1.5, 1.3, 1.6, YELLOW, [2.4, 3, -0.6], 0.08).box(1.56, 0.75, 1.35, GLASS, [2.44, 3.15, -0.6]).box(1.2, 0.75, 1.66, GLASS, [2.44, 3.15, -0.6]);
  out.box(0.1, 0.8, 2.2, DARK, [3.88, 1.8, 0]);
  // Кузов расширяется кверху, передний борт нависает над кабиной.
  const low = [[1.4, 2, 1.2], [-3.8, 2.3, 1.2]] as const;
  const top = [[1.7, 3.7, 1.75], [-4.3, 3.5, 1.75]] as const;
  for (const s of [-1, 1]) {
    const q: V3[] = [
      [low[0][0], low[0][1], s * low[0][2]],
      [low[1][0], low[1][1], s * low[1][2]],
      [top[1][0], top[1][1], s * top[1][2]],
      [top[0][0], top[0][1], s * top[0][2]],
    ];
    if (s < 0) out.quad(q[0], q[1], q[2], q[3], YELLOW).quad(q[3], q[2], q[1], q[0], 0xb07a12);
    else out.quad(q[3], q[2], q[1], q[0], YELLOW).quad(q[0], q[1], q[2], q[3], 0xb07a12);
    for (const x of [0.6, -1.2, -3]) out.beam([x, 2.1, s * 1.28], [x - 0.1, 3.55, s * 1.76], 0.22, 0.16, 0xd08f10);
  }
  out.box(0.2, 1.75, 3.2, YELLOW, [1.55, 2.85, 0]);
  out.box(1.5, 0.16, 3.5, YELLOW, [2.4, 3.8, 0], 0.04);
  out.box(5.4, 0.2, 2.4, 0xb07a12, [-1.2, 2.2, 0]);
  if (loaded) {
    const load = heap(kit, 1.9, STONE.white, 5);
    out.merge(load, new THREE.Matrix4().makeScale(1.35, 0.95, 0.85).setPosition(-1.2, 2.9, 0));
    out.box(5.2, 0.8, 3, STONE.whiteDark, [-1.3, 2.75, 0]);
  }
  return out;
}

/** Наклонный транспортёр: верхний конец по +x, под ним куча. */
export function conveyor(kit: PortKit, length: number, tint: Tint = STONE.sand): Model {
  const out = kit.model();
  const X = length / 2;
  const y = (x: number) => 0.9 + ((x + X) / length) * length * 0.36;
  const a: V3 = [-X, y(-X), 0];
  const b: V3 = [X, y(X), 0];
  out.beam([a[0], a[1] + 0.2, 0], [b[0], b[1] + 0.2, 0], 1.1, 0.14, DARK);
  for (const s of [-1, 1]) {
    for (const h of [0, 0.75]) out.beam([a[0], a[1] - h, s * 0.7], [b[0], b[1] - h, s * 0.7], 0.14, 0.16, YELLOW);
    const n = Math.round(length / 1.7);
    for (let i = 0; i < n; i++) {
      const p = -X + (length * i) / n;
      const q = -X + (length * (i + 1)) / n;
      out.beam([p, y(p) - 0.75, s * 0.7], [q, y(q), s * 0.7], 0.08, 0.08, 0xd08f10);
    }
    for (const x of [-X * 0.45, X * 0.45]) out.beam([x, 0, s * 1.3], [x, y(x) - 0.7, s * 0.6], 0.2, 0.2, STEEL);
  }
  // Груз на ленте.
  for (let x = -X + 1; x < X - 0.5; x += 1.35) out.box(0.9, 0.35, 0.75, tint, [x, y(x) + 0.42, 0], 0.12);
  out.cylinder(0.42, 0.42, 1.3, 10, DARK, [X, b[1] + 0.08, 0], "z");
  out.box(2, 1.5, 2.2, STEEL, [-X, 0.75, 0], 0.08);
  const pile = heap(kit, length * 0.3, tint, 9);
  return out.merge(pile, new THREE.Matrix4().makeTranslation(X + 0.8, 0, 0));
}

/** Дробилка: рама, приёмный бункер, корпус с крышей и лестница. */
export function crusher(kit: PortKit): Model {
  const out = kit.model();
  const { concrete, crane } = PORT_COLORS;
  out.box(13, 0.5, 8.4, concrete, [0, 0.2, 0], 0.06);
  for (const x of [-5.4, -1.8, 1.8, 5.4]) {
    for (const z of [-3.2, 3.2]) out.beam([x, 0.3, z], [x, 6, z], 0.36, 0.36, STEEL);
    out.box(0.3, 0.34, 6.8, STEEL, [x, 6, 0]);
  }
  for (const z of [-3.2, 3.2]) {
    out.box(11.2, 0.34, 0.3, STEEL, [0, 6, z]);
    for (const x of [-5.4, 1.8]) out.beam([x, 0.6, z], [x + 3.6, 5.8, z], 0.16, 0.16, RUST).beam([x + 3.6, 0.6, z], [x, 5.8, z], 0.16, 0.16, RUST);
  }
  // Корпус дробилки и площадка с перилами.
  out.box(5.2, 3.8, 5, 0x4f7d85, [2.6, 2.6, 0], 0.12);
  out.cylinder(1.2, 1.2, 0.5, 14, DARK, [2.6, 2.7, 2.72], "z").cylinder(0.9, 0.9, 0.5, 14, DARK, [5, 3.3, 2.72], "z").box(2.6, 0.24, 0.3, DARK, [3.8, 3.95, 2.75]);
  out.box(11.6, 0.18, 7.4, 0x6a6f70, [0, 6.25, 0]);
  for (const z of [-3.6, 3.6]) {
    for (let x = -5.7; x <= 5.8; x += 1.9) out.box(0.09, 1.1, 0.09, crane, [x, 6.9, z]);
    out.box(11.5, 0.09, 0.09, crane, [0, 7.45, z]);
  }
  // Приёмный бункер воронкой.
  const rim = (y: number, w: number, d: number): V3[] => [[-2.8 - w, y, -d], [-2.8 + w, y, -d], [-2.8 + w, y, d], [-2.8 - w, y, d]];
  const low = rim(3.2, 0.9, 0.9);
  const top = rim(8.6, 2.8, 3);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    out.quad(low[j], low[i], top[i], top[j], YELLOW).quad(top[j], top[i], low[i], low[j], 0x8c6a22);
  }
  out.merge(heap(kit, 2.3, STONE.ochre, 3), new THREE.Matrix4().makeTranslation(-2.8, 7.1, 0));
  // Будка оператора под крышей.
  out.box(3, 2.4, 3, 0xe6dcc8, [3.6, 7.5, -1.4], 0.06).box(3.04, 0.9, 2.4, GLASS, [3.6, 7.8, -1.4]).box(2.4, 0.9, 3.04, GLASS, [3.6, 7.8, -1.4]);
  out.box(3.6, 0.2, 3.6, 0xb4472d, [3.6, 8.8, -1.4], 0.04);
  // Лестница и транспортёр к куче.
  out.beam([7, 0.3, 2.6], [5.6, 6.2, 2.6], 0.9, 0.16, crane);
  const belt = conveyor(kit, 13, STONE.white);
  return out.merge(belt, new THREE.Matrix4().makeRotationY(-Math.PI / 2).setPosition(-0.5, 0, 9.4));
}

/** Щит со стрелками на внешней стороне поворота. Лицом в +z. */
export function chevron(kit: PortKit): Model {
  const out = kit.model();
  for (const x of [-1.1, 1.1]) out.box(0.14, 1.5, 0.14, STEEL, [x, 0.75, -0.08]);
  out.box(3, 1, 0.12, DARK, [0, 1.15, 0], 0.02);
  for (const x of [-1, 0, 1]) {
    // Стрелка указывает на −x: дорога идёт против часовой стрелки.
    const z = 0.08;
    out.quad([x + 0.02, 0.75, z], [x + 0.36, 0.75, z], [x + 0.02, 1.15, z], [x - 0.32, 1.15, z], YELLOW);
    out.quad([x - 0.32, 1.15, z], [x + 0.02, 1.15, z], [x + 0.36, 1.55, z], [x + 0.02, 1.55, z], YELLOW);
  }
  return out;
}

/** Сухой куст. */
export function shrub(kit: PortKit, seed: number): Model {
  const random = seeded(seed);
  const out = kit.model();
  for (let i = 0; i < 4; i++) {
    const k = 0.5 + random() * 0.35;
    const m = new THREE.Matrix4().makeScale(k, k * 0.9, k).setPosition((random() - 0.5) * 1.3, 0, (random() - 0.5) * 1.3);
    out.merge(boulder(kit, seed * 10 + i, i % 2 ? 0x7d8a3c : 0x96994a), m);
  }
  return out;
}

/** Две шины одна на другой, верхняя светлая. */
export function tyres(kit: PortKit): Model {
  const out = kit.model();
  for (const [y, tint] of [[0.2, 0x26282b], [0.58, 0xe8e2d4]] as const) {
    out.cylinder(0.5, 0.5, 0.36, 12, tint, [0, y, 0]).cylinder(0.27, 0.27, 0.37, 10, 0x0d0e10, [0, y + 0.002, 0]);
  }
  return out;
}
