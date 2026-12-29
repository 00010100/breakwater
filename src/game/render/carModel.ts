import * as THREE from "three";
import type { TrapId } from "../content/weapons";
import type { Livery } from "./livery";
import { Model, mix3, type Tint, type V3 } from "./shapes";

// Модель «Шершня». Собрана в коде: нос смотрит в -z, колёса стоят на y = 0.
// Для гонки силуэт и крупные детали, для гаража ещё болты, решётки и шланги.

export type CarDetail = "race" | "garage";

const STEEL = 0x4b5058;
const DARK = 0x25282d;
const LIGHT_STEEL = 0x8b9198;
const RED = 0xd23a22;
const TANK = 0xf2b01c;
const HOOK = 0xf2b01c;
/** Больше 1: светится и в тени. */
const HEADLIGHT: Tint = [3.2, 3, 2.4];
const TAILLIGHT: Tint = [2.6, 0.12, 0.06];
const LED: Tint = [3, 0.35, 0.15];

export const WHEEL = { radius: 0.47, width: 0.36, x: 0.81, z: 1.3 };

/** Сечение кузова: высоты и половины ширин снизу вверх. */
type Station = readonly [z: number, sill: number, wSill: number, mid: number, wMid: number, belt: number, wBelt: number, top: number, wTop: number, crown: number];

const BODY: readonly Station[] = [
  [-1.98, 0.44, 0.6, 0.62, 0.74, 0.78, 0.76, 0.84, 0.64, 0.86],
  [-1.78, 0.38, 0.72, 0.64, 0.85, 0.88, 0.85, 0.96, 0.72, 0.99],
  [-1.25, 0.36, 0.78, 0.67, 0.88, 0.98, 0.87, 1.05, 0.74, 1.09],
  [-0.62, 0.34, 0.8, 0.69, 0.89, 1.05, 0.87, 1.12, 0.77, 1.15],
  [0.45, 0.34, 0.8, 0.7, 0.89, 1.08, 0.87, 1.14, 0.78, 1.16],
  [1.3, 0.36, 0.79, 0.71, 0.89, 1.1, 0.87, 1.16, 0.77, 1.18],
  [1.82, 0.42, 0.74, 0.72, 0.85, 1.08, 0.84, 1.14, 0.72, 1.16],
  [2.0, 0.5, 0.66, 0.74, 0.79, 1.0, 0.79, 1.06, 0.68, 1.07],
];

const section = ([z, sill, wSill, mid, wMid, belt, wBelt, top, wTop, crown]: Station): V3[] => {
  const right: V3[] = [
    [wSill, sill, z],
    [wMid, mid, z],
    [wBelt, belt, z],
    [wTop, top, z],
  ];
  const left = right.map(([x, y]): V3 => [-x, y, z]).reverse();
  return [...right, [0, crown, z], ...left];
};

/** Грань по четырём углам: на ней размечаются окна и решётки. */
class Face {
  private readonly c: readonly [V3, V3, V3, V3];
  private readonly n: V3;

  /** Углы против часовой стрелки, если смотреть снаружи. */
  constructor(a: V3, b: V3, c: V3, d: V3) {
    this.c = [a, b, c, d];
    const u = c.map((q, i) => q - a[i]) as unknown as V3;
    const v = d.map((q, i) => q - b[i]) as unknown as V3;
    const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n);
    this.n = [n[0] / l, n[1] / l, n[2] / l];
  }

  at(s: number, t: number, out = 0): V3 {
    const [a, b, c, d] = this.c;
    const p = mix3(mix3(a, b, s), mix3(d, c, s), t);
    return [p[0] + this.n[0] * out, p[1] + this.n[1] * out, p[2] + this.n[2] * out];
  }
}

export interface CarModels {
  /** Кузов с ракетной установкой. */
  body: Model;
  traps: Record<TrapId, Model>;
  /** Колесо в начале координат, ось вдоль x. Наружная сторона +x. */
  wheel: Model;
  /** Упрощённый силуэт для тени на земле. */
  shadow: THREE.BufferGeometry;
}

export function buildCar(livery: Livery, detail: CarDetail): CarModels {
  const fine = detail === "garage";
  const { plain, glass, hazard } = livery;
  const part = () => new Model(plain);
  const painted = () => new Model(plain, livery.paint);
  const WHITE = 0xffffff;

  const body = part();
  // Крашеные панели: цвет команды подставит repaint.
  const paint = painted();
  const bolt = (m: Model, at: V3, axis: "x" | "y" | "z", r = 0.028, tint: Tint = LIGHT_STEEL) => {
    if (fine) m.cylinder(r, r * 0.7, r * 0.9, 6, tint, at, axis, false);
  };

  paint.loft(BODY.map(section), WHITE);
  // Тёмный низ и колёсные арки.
  body.box(1.5, 0.2, 3.7, DARK, [0, 0.42, 0]);
  for (const s of [-1, 1]) {
    for (const z of [-WHEEL.z, WHEEL.z]) {
      const n = fine ? 14 : 8;
      const x = s * 0.897;
      for (let i = 0; i < n; i++) {
        const a = (Math.PI * i) / n;
        const b = (Math.PI * (i + 1)) / n;
        const rim = (q: number): V3 => [x, 0.42 + Math.sin(q) * 0.6, z + Math.cos(q) * 0.6];
        const mid: V3 = [x, 0.42, z];
        if (s > 0) body.tri(mid, rim(b), rim(a), 0x0c0d0f);
        else body.tri(mid, rim(a), rim(b), 0x0c0d0f);
      }
      // Расширитель арки: гранёная дуга.
      const angles = [-0.12, 0.5, 1.12, 2.02, 2.64, 3.26];
      const arch = angles.map((q): V3[] => {
        const c = Math.cos(q);
        const h = Math.sin(q);
        const p = (r: number, px: number): V3 => [px, 0.46 + h * r, z + c * r];
        return [p(0.56, 0.86), p(0.72, 0.84), p(0.7, 0.97), p(0.64, 1.02), p(0.56, 1.02)];
      });
      const flare = part().loft(arch, STEEL);
      for (const q of [0.2, 0.8, 1.57, 2.34, 2.94]) bolt(flare, [1.02, 0.46 + Math.sin(q) * 0.61, z + Math.cos(q) * 0.61], "x", 0.03);
      body.merge(s > 0 ? flare : flare.mirrored());
    }
    // Подножка с кронштейнами.
    body.box(0.24, 0.09, 1.3, STEEL, [s * 0.92, 0.36, 0], 0.03);
    for (const z of [-0.45, 0.45]) body.box(0.2, 0.05, 0.1, DARK, [s * 0.82, 0.42, z]);
    if (fine) for (let z = -0.5; z <= 0.5; z += 0.2) body.box(0.17, 0.02, 0.06, LIGHT_STEEL, [s * 0.94, 0.41, z]);
    // Зеркала.
    body.box(0.24, 0.17, 0.12, STEEL, [s * 1.02, 1.2, -0.42], 0.03);
    body.beam([s * 0.84, 1.1, -0.44], [s * 0.96, 1.16, -0.43], 0.05, 0.05, DARK);
    if (fine) body.box(0.2, 0.13, 0.01, 0xa9c4d0, [s * 1.02, 1.2, -0.355]);
  }

  // Кабина: наклонные стойки, фаска по краю крыши.
  const lower: [V3, V3, V3, V3] = [[-0.77, 1.1, -0.66], [0.77, 1.1, -0.66], [0.77, 1.12, 1.92], [-0.77, 1.12, 1.92]];
  const upper: [V3, V3, V3, V3] = [[-0.61, 1.6, 0.02], [0.61, 1.6, 0.02], [0.61, 1.62, 1.44], [-0.61, 1.62, 1.44]];
  const ridge: [V3, V3, V3, V3] = [[-0.54, 1.67, 0.12], [0.54, 1.67, 0.12], [0.54, 1.69, 1.36], [-0.54, 1.69, 1.36]];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    paint.quad(lower[j], lower[i], upper[i], upper[j], WHITE);
    paint.quad(upper[j], upper[i], ridge[i], ridge[j], WHITE);
  }
  paint.quad(ridge[3], ridge[2], ridge[1], ridge[0], WHITE);

  const pane = (f: Face, s0: number, t0: number, s1: number, t1: number, s2 = s1, s3 = s0) => {
    const o = 0.012;
    body.quad(f.at(s0, t0, o), f.at(s1, t0, o), f.at(s2, t1, o), f.at(s3, t1, o), WHITE, glass);
    if (!fine) return;
    // Уплотнитель вокруг стекла.
    const loop: [number, number][] = [[s0, t0], [s1, t0], [s2, t1], [s3, t1]];
    loop.forEach(([s, t], i) => {
      const [q, r] = loop[(i + 1) % 4];
      body.beam(f.at(s, t, o), f.at(q, r, o), 0.022, 0.022, DARK);
    });
  };
  const wind = new Face(lower[1], lower[0], upper[0], upper[1]);
  pane(wind, 0.05, 0.1, 0.95, 0.93);
  const tail = new Face(lower[3], lower[2], upper[2], upper[3]);
  pane(tail, 0.08, 0.16, 0.92, 0.9);
  for (const s of [-1, 1]) {
    const f = s > 0 ? new Face(lower[2], lower[1], upper[1], upper[2]) : new Face(lower[0], lower[3], upper[3], upper[0]);
    // Вдоль грани: справа корма слева, слева наоборот.
    const u = (q: number) => (s > 0 ? 1 - q : q);
    const door = [0.1, 0.52, 0.5, 0.04].map(u);
    const rear = [0.56, 0.9, 0.95, 0.55].map(u);
    for (const [a, b, c, d] of [door, rear]) {
      if (s > 0) pane(f, b, 0.12, a, 0.88, d, c);
      else pane(f, a, 0.12, b, 0.88, c, d);
    }
    // Решётка на боковом окне.
    if (fine) {
      for (const t of [0.12, 0.37, 0.62, 0.88]) {
        const a = u(0.1 - 0.06 * t);
        const b = u(0.52 - 0.02 * t);
        body.beam(f.at(a, t, 0.05), f.at(b, t, 0.05), 0.02, 0.02, LIGHT_STEEL);
      }
      for (const q of [0.12, 0.2, 0.28, 0.36, 0.44, 0.51]) {
        body.beam(f.at(u(q), 0.1, 0.05), f.at(u(q - 0.03), 0.9, 0.05), 0.02, 0.02, LIGHT_STEEL);
      }
    }
  }
  if (fine) {
    for (const x of [-0.42, 0.18]) body.beam(wind.at(0.5 - x * 0.6, 0.07, 0.04), wind.at(0.5 - (x + 0.34) * 0.6, 0.5, 0.04), 0.02, 0.02, DARK);
  }

  // Капот: воздухозаборник и вентиляция.
  const scoop: V3[][] = [
    [[0.26, 1.02, -1.42], [0.24, 1.2, -1.4], [-0.24, 1.2, -1.4], [-0.26, 1.02, -1.42]],
    [[0.3, 1.06, -0.92], [0.24, 1.17, -0.92], [-0.24, 1.17, -0.92], [-0.3, 1.06, -0.92]],
  ];
  body.loft(scoop, STEEL);
  body.box(0.42, 0.1, 0.03, 0x0c0d0f, [0, 1.12, -1.425]);
  for (const s of [-1, 1]) {
    body.box(0.17, 0.03, 0.42, DARK, [s * 0.57, 1.085, -1.12], 0.01);
    if (fine) for (let i = 0; i < 4; i++) body.box(0.15, 0.02, 0.05, LIGHT_STEEL, [s * 0.57, 1.105, -1.27 + i * 0.1]);
    bolt(body, [s * 0.2, 1.21, -1.3], "y");
    bolt(body, [s * 0.2, 1.19, -1], "y");
  }

  // Морда: решётка, фары, бампер с полосами и кенгурятник.
  body.box(0.92, 0.26, 0.08, 0x0f1012, [0, 0.68, -1.98]);
  if (fine) for (let i = 0; i < 4; i++) body.box(0.9, 0.022, 0.05, STEEL, [0, 0.59 + i * 0.06, -2.02]);
  for (const s of [-1, 1]) {
    body.box(0.36, 0.2, 0.12, 0x101114, [s * 0.6, 0.76, -1.95], 0.03);
    body.box(0.28, 0.045, 0.03, HEADLIGHT, [s * 0.6, 0.815, -2.02]);
    body.box(0.05, 0.13, 0.03, HEADLIGHT, [s * 0.72, 0.755, -2.02]);
    if (fine) body.box(0.2, 0.03, 0.03, HEADLIGHT, [s * 0.59, 0.72, -2.02]);
    // Скошенный угол бампера с косыми полосами.
    const a: V3 = [s * 0.42, 0.34, -2.2];
    const b: V3 = [s * 0.98, 0.34, -1.98];
    const c: V3 = [s * 0.98, 0.62, -1.98];
    const d: V3 = [s * 0.42, 0.62, -2.2];
    if (s < 0) body.quad(a, b, c, d, WHITE, { ...hazard, u1: hazard.u0 + (hazard.u1 - hazard.u0) * 0.6 });
    else body.quad(b, a, d, c, WHITE, { ...hazard, u1: hazard.u0 + (hazard.u1 - hazard.u0) * 0.6 });
    const back = (p: V3): V3 => [p[0], p[1], p[2] + 0.26];
    const top: [V3, V3, V3, V3] = [d, c, back(c), back(d)];
    const low: [V3, V3, V3, V3] = [b, a, back(a), back(b)];
    if (s < 0) body.quad(...top, STEEL).quad(...low, STEEL);
    else body.quad(top[3], top[2], top[1], top[0], STEEL).quad(low[3], low[2], low[1], low[0], STEEL);
    body.box(0.03, 0.28, 0.3, STEEL, [s * 0.985, 0.48, -1.86]);
    // Стойки кенгурятника.
    body.beam([s * 0.3, 0.32, -2.22], [s * 0.3, 0.84, -2.2], 0.09, 0.09, STEEL, 0.02);
    body.beam([s * 0.3, 0.84, -2.2], [s * 0.3, 0.98, -1.98], 0.08, 0.08, STEEL, 0.02);
    if (fine) {
      const ring = new THREE.TorusGeometry(0.075, 0.022, 8, 14).rotateY(Math.PI / 2);
      body.geometry(ring.translate(s * 0.52, 0.3, -2.24), HOOK);
      bolt(body, [s * 0.86, 0.56, -2.05], "z", 0.022);
    }
  }
  body.box(0.86, 0.26, 0.2, STEEL, [0, 0.47, -2.12], 0.04);
  for (const y of [0.66, 0.84]) body.beam([-0.66, y, -2.17], [0.66, y, -2.17], 0.07, 0.07, STEEL, 0.02);

  // Корма: бампер, фонари, выхлоп.
  body.box(1.72, 0.24, 0.2, STEEL, [0, 0.5, 2.04], 0.05);
  const strip = { ...hazard, u1: hazard.u0 + (hazard.u1 - hazard.u0) * 0.8 };
  body.quad([-0.5, 0.42, 2.146], [0.5, 0.42, 2.146], [0.5, 0.58, 2.146], [-0.5, 0.58, 2.146], WHITE, strip);
  for (const s of [-1, 1]) {
    body.box(0.26, 0.17, 0.08, 0x101114, [s * 0.62, 0.9, 1.99], 0.02);
    body.box(0.22, 0.11, 0.05, TAILLIGHT, [s * 0.62, 0.91, 2.02]);
    body.cylinder(0.06, 0.07, 0.2, 8, LIGHT_STEEL, [s * 0.5, 0.35, 2.05], "z");
    bolt(body, [s * 0.74, 0.5, 2.15], "z");
  }

  // Багажник на крыше и ракетная установка: три трубы.
  for (const z of [0.3, 1.05]) {
    body.box(1.24, 0.07, 0.12, STEEL, [0, 1.8, z], 0.02);
    for (const s of [-1, 1]) {
      body.box(0.14, 0.14, 0.2, STEEL, [s * 0.52, 1.73, z], 0.03);
      bolt(body, [s * 0.52, 1.85, z], "y", 0.032);
    }
  }
  const sides = fine ? 8 : 6;
  for (const x of [-0.37, 0, 0.37]) {
    body.cylinder(0.17, 0.17, 1.05, sides, STEEL, [x, 2, 0.62], "z", false);
    body.cylinder(0.182, 0.182, 0.24, sides, TANK, [x, 2, 0.42], "z", false);
    body.cylinder(0.185, 0.185, 0.1, sides, DARK, [x, 2, 1.12], "z", false);
    body.cylinder(0.02, 0.145, 0.4, fine ? 14 : 7, RED, [x, 2, -0.1], "z");
    body.cylinder(0.145, 0.145, 0.06, fine ? 14 : 7, 0xb9b2a6, [x, 2, 0.12], "z");
    if (fine) {
      body.cylinder(0.1, 0.12, 0.08, 10, 0x0c0d0f, [x, 2, 1.18], "z");
      for (const z of [0.42, 0.95]) body.box(0.1, 0.03, 0.09, LIGHT_STEEL, [x, 2.17, z], 0.01);
      bolt(body, [x, 2.185, 0.95], "y", 0.022, DARK);
    }
  }
  for (const z of [0.34, 0.92]) body.box(1.16, 0.1, 0.1, STEEL, [0, 1.87, z], 0.02);

  // Рама под задний модуль стоит всегда.
  for (const s of [-1, 1]) {
    body.beam([s * 0.5, 1.1, 1.98], [s * 0.5, 1.5, 1.98], 0.06, 0.06, STEEL);
    body.beam([s * 0.5, 1.5, 2], [s * 0.5, 1.5, 1.42], 0.06, 0.06, STEEL);
  }
  body.box(1.14, 0.05, 0.5, DARK, [0, 1.5, 1.76]);

  // Бак масла: бочка поперёк, хомуты, горловина, капля.
  const oil = part();
  oil.cylinder(0.27, 0.27, 0.94, fine ? 16 : 10, TANK, [0, 1.8, 1.77], "x");
  for (const s of [-1, 1]) {
    oil.cylinder(s > 0 ? 0.27 : 0.17, s > 0 ? 0.17 : 0.27, 0.1, fine ? 16 : 10, TANK, [s * 0.52, 1.8, 1.77], "x");
    oil.cylinder(0.285, 0.285, 0.07, fine ? 16 : 10, STEEL, [s * 0.32, 1.8, 1.77], "x");
    oil.box(0.12, 0.12, 0.34, STEEL, [s * 0.32, 1.56, 1.77], 0.02);
    bolt(oil, [s * 0.32, 2.09, 1.77], "y", 0.026);
  }
  oil.cylinder(0.11, 0.11, 0.1, 10, STEEL, [0, 2.09, 1.77]);
  oil.cylinder(0.14, 0.14, 0.05, 10, DARK, [0, 2.15, 1.77]);
  oil.quad([-0.17, 1.63, 2.046], [0.17, 1.63, 2.046], [0.17, 1.97, 2.046], [-0.17, 1.97, 2.046], TANK, livery.drop);
  if (fine) {
    oil.pipe([[0.5, 1.72, 1.9], [0.68, 1.68, 1.98], [0.7, 1.4, 2.04], [0.62, 1.12, 2.02]], 0.035, 8, DARK, 18);
    oil.pipe([[-0.5, 1.9, 1.7], [-0.66, 1.86, 1.62], [-0.66, 1.55, 1.56], [-0.55, 1.42, 1.5]], 0.028, 8, DARK, 18);
    oil.box(0.12, 0.05, 0.05, RED, [0.56, 1.9, 1.92], 0.01);
  }

  // Кассета мин: два диска на лотке, на каждом огонёк.
  const mine = part();
  mine.box(1.1, 0.06, 0.54, STEEL, [0, 1.55, 1.77], 0.02);
  for (const s of [-1, 1]) {
    for (const level of fine ? [0, 1] : [0]) {
      const y = 1.68 + level * 0.2;
      const n = fine ? 16 : 10;
      mine.cylinder(0.25, 0.23, 0.17, n, DARK, [s * 0.27, y, 1.77]);
      mine.cylinder(0.255, 0.255, 0.045, n, TANK, [s * 0.27, y, 1.77]);
    }
    const top = fine ? 1.98 : 1.78;
    if (!fine) mine.cylinder(0.24, 0.24, 0.16, 10, DARK, [s * 0.27, 1.84, 1.77]);
    mine.cylinder(0.1, 0.07, 0.07, 8, LED, [s * 0.27, fine ? top : 1.95, 1.77]);
    mine.beam([s * 0.56, 1.52, 1.52], [s * 0.56, 2, 1.52], 0.05, 0.05, STEEL);
    mine.beam([s * 0.56, 1.52, 2.02], [s * 0.56, 2, 2.02], 0.05, 0.05, STEEL);
    mine.beam([s * 0.56, 2, 1.5], [s * 0.56, 2, 2.04], 0.05, 0.05, STEEL);
    for (let i = 0; fine && i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      mine.cylinder(0.025, 0.012, 0.06, 6, LIGHT_STEEL, [s * 0.27 + Math.cos(a) * 0.17, 1.98, 1.77 + Math.sin(a) * 0.17]);
    }
  }

  return {
    body: join(paint, body),
    traps: { oil, mine },
    wheel: buildWheel(livery, fine),
    shadow: buildShadow(),
  };
}

/** Где в модели кузова кончаются крашеные вершины. */
const paintedVertices = new WeakMap<Model, number>();

function join(paint: Model, rest: Model): Model {
  const count = paint.pos.length / 3;
  paint.merge(rest);
  paintedVertices.set(paint, count);
  return paint;
}

/** Цвета вершин кузова с краской команды. */
export function repaint(body: Model, color: number): Float32Array {
  const out = Float32Array.from(body.color);
  const c = new THREE.Color(color);
  const n = paintedVertices.get(body) ?? 0;
  for (let i = 0; i < n; i++) {
    out[i * 3] *= c.r;
    out[i * 3 + 1] *= c.g;
    out[i * 3 + 2] *= c.b;
  }
  return out;
}

function buildWheel(livery: Livery, fine: boolean): Model {
  const m = new Model(livery.plain);
  const { radius: R, width: W } = WHEEL;
  const n = fine ? 22 : 12;
  // Профиль шины от внутренней стороны к наружной.
  const profile: [number, number][] = [
    [-W / 2, R * 0.62],
    [-W / 2, R * 0.84],
    [-W * 0.38, R * 0.985],
    [W * 0.38, R * 0.985],
    [W / 2, R * 0.84],
    [W / 2, R * 0.62],
    [W * 0.3, R * 0.58],
  ];
  const ring = ([x, r]: [number, number], a: number): V3 => [x, Math.cos(a) * r, Math.sin(a) * r];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const b = ((i + 1) / n) * Math.PI * 2;
    for (let k = 0; k + 1 < profile.length; k++) {
      const tread = k === 2;
      const tint: Tint = tread ? 0xffffff : k >= 5 ? LIGHT_STEEL : 0x1c1e21;
      m.quad(ring(profile[k], a), ring(profile[k + 1], a), ring(profile[k + 1], b), ring(profile[k], b), tint, tread ? livery.tread : undefined);
    }
    // Зацепы грунтовой шины.
    if (fine) {
      const at = (a + b) / 2;
      const lug = new Model(livery.plain);
      for (const s of [-1, 1]) lug.box(W * 0.36, 0.05, 0.075, 0x2b2d31, [s * W * 0.27, R + 0.005, s * 0.03], 0.012);
      m.merge(lug, new THREE.Matrix4().makeRotationX(at));
    }
  }
  // Диск со спицами.
  m.cylinder(R * 0.6, R * 0.6, 0.03, n, 0x15171a, [W * 0.18, 0, 0], "x");
  const spokes = fine ? 6 : 5;
  for (let i = 0; i < spokes; i++) {
    const spoke = new Model(livery.plain).box(0.06, R * 0.5, 0.085, LIGHT_STEEL, [W * 0.3, R * 0.33, 0], fine ? 0.02 : 0);
    m.merge(spoke, new THREE.Matrix4().makeRotationX((i / spokes) * Math.PI * 2));
  }
  m.cylinder(R * 0.22, R * 0.16, 0.09, fine ? 12 : 6, STEEL, [W * 0.36, 0, 0], "x");
  if (fine) {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.5;
      m.cylinder(0.016, 0.012, 0.03, 6, LIGHT_STEEL, [W * 0.36 + 0.03, Math.cos(a) * R * 0.14, Math.sin(a) * R * 0.14], "x");
    }
  }
  return m;
}

/** Силуэт из нескольких коробок: по нему рисуется тень на земле. */
function buildShadow(): THREE.BufferGeometry {
  const m = new Model({ u0: 0, v0: 0, u1: 1, v1: 1 });
  m.box(1.8, 0.75, 4.15, 0, [0, 0.72, 0], 0.12);
  m.loft([[[-0.72, 1.1, -0.6], [0.72, 1.1, -0.6], [0.72, 1.1, 1.9], [-0.72, 1.1, 1.9]], [[-0.58, 1.66, 0.05], [0.58, 1.66, 0.05], [0.58, 1.66, 1.42], [-0.58, 1.66, 1.42]]], 0);
  m.box(1.1, 0.36, 1.3, 0, [0, 2, 0.55]);
  m.box(1.1, 0.5, 0.52, 0, [0, 1.8, 1.77]);
  for (const x of [-WHEEL.x, WHEEL.x]) for (const z of [-WHEEL.z, WHEEL.z]) m.box(WHEEL.width, WHEEL.radius * 1.8, WHEEL.radius * 1.9, 0, [x, WHEEL.radius * 0.9, z]);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(m.pos, 3));
  return g;
}
