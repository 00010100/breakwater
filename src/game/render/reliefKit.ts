import type { PortKit } from "./portKit";
import type { Model, Tint, V3 } from "./shapes";

// Знаки и ворота трасс с высотой. Предмет стоит в начале координат, вперёд по
// ходу — минус z, лицом к водителю — плюс z.

const STEEL = 0x59616b;
const YELLOW = 0xf2b52a;
const INK = 0x1d2229;

type P2 = readonly [number, number];

/** Плоская выпуклая фигура на щите, лицом к водителю. Точки против часовой стрелки. */
function shape(to: Model, points: readonly P2[], z: number, tint: Tint): void {
  const at = ([x, y]: P2): V3 => [x, y, z];
  for (let i = 1; i + 1 < points.length; i++) to.tri(at(points[0]), at(points[i]), at(points[i + 1]), tint);
}

/** Полоса от точки к точке. */
function line(to: Model, a: P2, b: P2, width: number, z: number, tint: Tint): void {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [nx, ny] = [(-(b[1] - a[1]) / len) * (width / 2), ((b[0] - a[0]) / len) * (width / 2)];
  shape(to, [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]], z, tint);
}

/** jump — трамплин впереди, detour — объезд в эту сторону, turn — крутой поворот. dir: 1 — вправо. */
export type SignKind = "jump" | "detour" | "turn";

/** Дорожный знак на двух стойках. */
export function sign(kit: PortKit, kind: SignKind, dir: 1 | -1 = 1, face: Tint = YELLOW): Model {
  const out = kit.model();
  const [w, h, low] = [2.6, 2, 1.5];
  for (const x of [-0.85, 0.85]) out.box(0.14, low + h, 0.14, STEEL, [x, (low + h) / 2, -0.1]);
  out.box(w, h, 0.12, INK, [0, low + h / 2, 0], 0.03);
  const mid = low + h / 2;
  shape(out, [[-w / 2 + 0.09, low + 0.09], [w / 2 - 0.09, low + 0.09], [w / 2 - 0.09, low + h - 0.09], [-w / 2 + 0.09, low + h - 0.09]], 0.07, face);
  const z = 0.085;
  if (kind === "jump") {
    // Рампа клином и дуга полёта над ней.
    shape(out, [[-1, mid - 0.7], [0.05, mid - 0.7], [0.05, mid - 0.1]], z, INK);
    const arc: P2[] = [[0.1, mid + 0.12], [0.4, mid + 0.42], [0.72, mid + 0.4], [0.95, mid + 0.02]];
    for (let i = 0; i + 1 < arc.length; i++) line(out, arc[i], arc[i + 1], 0.17, z, INK);
    shape(out, [[0.7, mid - 0.02], [0.92, mid - 0.38], [1.12, mid + 0.02]], z, INK);
  } else if (kind === "detour") {
    const x = (v: number): number => v * dir;
    line(out, [x(-0.55), mid - 0.75], [x(-0.55), mid - 0.1], 0.22, z, INK);
    line(out, [x(-0.6), mid - 0.18], [x(0.35), mid + 0.36], 0.22, z, INK);
    const head: P2[] = [[x(0.86), mid + 0.62], [x(0.22), mid + 0.66], [x(0.52), mid + 0.08]];
    shape(out, dir > 0 ? head : head.slice().reverse(), z, INK);
  } else {
    for (const k of [-0.75, -0.05, 0.65]) {
      const x = (v: number): number => (k + v) * dir;
      const upper: P2[] = [[x(0), mid + 0.72], [x(-0.3), mid + 0.72], [x(0.12), mid], [x(0.42), mid]];
      const lower: P2[] = [[x(0.42), mid], [x(0.12), mid], [x(-0.3), mid - 0.72], [x(0), mid - 0.72]];
      for (const p of [upper, lower]) shape(out, dir > 0 ? p : p.slice().reverse(), z, INK);
    }
  }
  return out;
}

/** Ворота старта: две стойки и балка с шашками. half — от середины дороги до стойки. */
export function startGate(kit: PortKit, half: number, height: number, tint: Tint, dark: Tint = INK): Model {
  const out = kit.model();
  for (const x of [-half, half]) {
    out.box(1.1, 0.7, 1.1, dark, [x, 0.35, 0], 0.08);
    out.box(0.55, height, 0.55, tint, [x, height / 2, 0], 0.05);
  }
  out.box(half * 2 + 0.6, 1.3, 0.6, tint, [0, height + 0.3, 0], 0.05);
  const n = Math.floor((half * 2 - 1) / 0.6);
  for (let i = 0; i < n; i++) {
    for (const row of [0, 1]) {
      const x = (i - (n - 1) / 2) * 0.6;
      const color = (i + row) % 2 ? 0xf3efe6 : INK;
      for (const z of [-0.32, 0.32]) out.box(0.6, 0.5, 0.05, color, [x, height + 0.05 + row * 0.5, z]);
      out.box(0.6, 0.04, 0.6, color, [x, height + 0.97, 0]);
    }
  }
  return out;
}

/** Фонарь: стойка и вынос к дороге (по x). */
export function lamp(kit: PortKit, height: number, reach: number, tint: Tint): Model {
  const out = kit.model();
  out.box(0.5, 0.5, 0.5, tint, [0, 0.25, 0], 0.06);
  out.beam([0, 0.3, 0], [0, height, 0], 0.16, 0.16, tint);
  out.beam([0, height - 0.1, 0], [reach, height + 0.35, 0], 0.13, 0.13, tint);
  out.box(0.95, 0.14, 0.34, tint, [reach, height + 0.38, 0], 0.03);
  return out;
}

/** Ель: три яруса, на верхних снег. */
export function pine(kit: PortKit, height: number, needles: Tint, snow: Tint | null): Model {
  const out = kit.model();
  out.cylinder(0.14, 0.1, height * 0.25, 5, 0x5a4634, [0, height * 0.12, 0]);
  for (const [k, r, from] of [[0.5, 0.3, 0.16], [0.42, 0.23, 0.4], [0.34, 0.155, 0.66]] as const) {
    out.cylinder(r * height, 0, k * height, 6, needles, [0, (from + k / 2) * height, 0], "y", false);
    if (snow !== null) out.cylinder(r * height * 0.62, 0, k * height * 0.62, 6, snow, [0, (from + k * 0.7) * height, 0], "y", false);
  }
  return out;
}

/** Солнечная панель на стойке: наклонена на юг. */
export function solarPanel(kit: PortKit): Model {
  const out = kit.model();
  const [w, d] = [8.4, 3.4];
  const [low, high] = [0.7, 2.5];
  for (const x of [-2.8, 2.8]) {
    out.beam([x, 0, 1.1], [x, low + 0.35, 1.1], 0.16, 0.16, STEEL);
    out.beam([x, 0, -1.1], [x, high - 0.35, -1.1], 0.16, 0.16, STEEL);
  }
  const at = (u: number, v: number, up = 0): V3 => [u * w * 0.5, low + (high - low) * (0.5 - v / 2) + up, (v * d) / 2];
  out.quad(at(-1, 1), at(1, 1), at(1, -1), at(-1, -1), 0xc9d2d8);
  out.quad(at(-1, -1, -0.06), at(1, -1, -0.06), at(1, 1, -0.06), at(-1, 1, -0.06), 0x3a4046);
  for (let i = 0; i < 6; i++) {
    for (const j of [0, 1]) {
      const u0 = -1 + (i * 2) / 6 + 0.02;
      const u1 = -1 + ((i + 1) * 2) / 6 - 0.02;
      const v0 = -1 + j + 0.04;
      const v1 = j - 0.04;
      out.quad(at(u0, v1, 0.02), at(u1, v1, 0.02), at(u1, v0, 0.02), at(u0, v0, 0.02), (i + j) % 2 ? 0x1d3f6e : 0x24508a);
    }
  }
  return out;
}
