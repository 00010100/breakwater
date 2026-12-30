import type * as THREE from "three";
import { seeded } from "../ai/random";

/** Насколько машина побита: 0 — цела, 1 — сколы и вмятины, 2 — смята, 3 — броня пробита. */
export type Harm = 0 | 1 | 2 | 3;

/** Доли брони, ниже которых видны сколы и дым. */
const CHIPPED = 0.65;
const CRUSHED = 0.3;

export const harmOf = (armour: number, breached: boolean): Harm => (breached ? 3 : armour < CRUSHED ? 2 : armour < CHIPPED ? 1 : 0);

/** Сколько вмятин на каждой ступени и насколько они широкие и глубокие, метры. */
const DENTS = [0, 5, 11, 11] as const;
const DENT = { radius: [0.4, 0.8], depth: [0.05, 0.1], heavy: 1.7 } as const;
/** Цвет голого металла под краской и сажи вокруг глубокой вмятины. */
const BARE = [0.13, 0.135, 0.15] as const;
const SOOT = [0.05, 0.05, 0.055] as const;

/** Вершины одной машины: кузов с оружием. */
export interface Shell {
  position: Float32Array;
  normal: Float32Array;
  color: Float32Array;
  /** Сколько первых вершин — крашеные панели: вмятины появляются на них. */
  painted: number;
  /** Вершины съёмной части сзади: при пробое её нет. */
  loose: readonly [number, number];
}

/** Повреждения кузова. Правит саму сетку, и только когда ступень сменилась. */
export class Wounds {
  private whole: { position: Float32Array; normal: Float32Array; color: Float32Array } | null = null;
  private shell: Shell | null = null;
  private shown: Harm = 0;

  /** Новый кузов: он целый. */
  wear(shell: Shell): void {
    this.shell = shell;
    this.whole = { position: shell.position.slice(), normal: shell.normal.slice(), color: shell.color.slice() };
    this.shown = 0;
  }

  /** Показать ступень harm. Рисунок вмятин у машины один и тот же: seed — её номер. */
  show(harm: Harm, seed: number, geometry: THREE.BufferGeometry): void {
    const { shell, whole } = this;
    if (!shell || !whole || harm === this.shown) return;
    this.shown = harm;
    shell.position.set(whole.position);
    shell.normal.set(whole.normal);
    shell.color.set(whole.color);
    if (harm > 0) this.dent(shell, whole, harm, seed);
    for (const name of ["position", "normal", "color"]) geometry.attributes[name].needsUpdate = true;
  }

  private dent({ position, normal, color, painted, loose }: Shell, whole: NonNullable<Wounds["whole"]>, harm: Harm, seed: number): void {
    const random = seeded(seed * 77 + 5);
    const between = ([a, b]: readonly [number, number]) => a + (b - a) * random();
    const strong = harm > 1 ? DENT.heavy : 1;
    const from = whole.position;
    const touched = new Set<number>();
    for (let n = 0; n < DENTS[harm]; n++) {
      const at = Math.floor(random() * painted) * 3;
      const [cx, cy, cz] = [from[at], from[at + 1], from[at + 2]];
      const radius = between(DENT.radius) * Math.sqrt(strong);
      const depth = between(DENT.depth) * strong;
      const scorched = random() < 0.35 * strong;
      const tone = scorched ? SOOT : BARE;
      for (let i = 0; i < painted * 3; i += 3) {
        const far = Math.hypot(from[i] - cx, from[i + 1] - cy, from[i + 2] - cz);
        if (far >= radius) continue;
        const k = 1 - far / radius;
        // Внутрь кузова: к его середине и вниз. Соседние грани сдвигаются одинаково, щелей не бывает.
        position[i] -= Math.sign(from[i]) * Math.min(Math.abs(from[i]), depth * k);
        position[i + 1] -= depth * 0.55 * k;
        position[i + 2] -= Math.sign(from[i + 2]) * depth * 0.6 * k;
        const bare = Math.min(1, k * 1.5) * (harm > 1 ? 0.85 : 0.6);
        for (let c = 0; c < 3; c++) color[i + c] += (tone[c] - color[i + c]) * bare;
        touched.add(Math.floor(i / 9));
      }
    }
    for (const t of touched) this.face(position, normal, t * 9);
    // Пробой сорвал навеску сзади: складываем её в точку внутри кузова.
    if (harm === 3) for (let i = loose[0] * 3; i < loose[1] * 3; i += 3) position.set([0, 0.7, 0], i);
  }

  /** Нормаль смятой грани. */
  private face(p: Float32Array, normal: Float32Array, i: number): void {
    const [ax, ay, az] = [p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]];
    const [bx, by, bz] = [p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]];
    const [x, y, z] = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    const size = Math.hypot(x, y, z);
    if (size < 1e-9) return;
    for (let k = 0; k < 9; k += 3) normal.set([x / size, y / size, z / size], i + k);
  }
}
