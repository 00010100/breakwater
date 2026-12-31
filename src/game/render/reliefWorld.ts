import * as THREE from "three";
import { seeded } from "../ai/random";
import type { Route } from "../ai/route";
import type { Path, Vec2 } from "../sim/spline";
import { MAIN, type Track, type TrackBranch, type Wall } from "../sim/track";
import { flat } from "./geometry";
import type { PortMaterials } from "./materials";
import type { Model, Tint, V3 } from "./shapes";
import { smoothstep } from "./textures";
import { CELL, TILE, withWorldUv, World } from "./world";

// Общее для трасс с высотой: дорога и борта идут по профилю, земля вокруг
// подходит к дороге, мосты и тоннели — отдельные предметы.

/** Сетка земли и сколько её видно за дорогой, метры. */
const GRID = 3;
const MARGIN = 84;
/** Клетка карты для земли: она видна всегда, поэтому крупнее, чем у предметов. */
const LAND_CELL = CELL * 2;
/** Соседние точки, между которыми больше этого по высоте, — обрыв: через него ничего не тянется, метры. */
const DROP = 0.7;
/** Полос поперёк асфальта. */
const LANES = 4;

/** Точка дороги для расчёта земли вокруг неё. */
interface Bed extends Vec2 {
  half: number;
  z: number;
}

/** Точка борта: направление вдоль него и высота дороги рядом. Дорога справа. */
export interface Edge extends Vec2 {
  tx: number;
  ty: number;
  z: number;
}

/** Сечение борта: сдвиг на дорогу (минус — от неё) и высота над ней, метры. */
export type Section = readonly (readonly [inset: number, h: number])[];

/** Треугольники одного полотна. */
interface Sheet {
  pos: number[];
  index: number[];
}

/** Плоские светящиеся предметы: вывески, полосы света, окна. На них не действует ни солнце, ни ночь. */
export class Glow {
  private readonly pos: number[] = [];
  private readonly color: number[] = [];
  private readonly c = new THREE.Color();

  quad(points: readonly [V3, V3, V3, V3], tint: number, power = 1): void {
    const { r, g, b } = this.c.setHex(tint).multiplyScalar(power);
    const [p, q, s, t] = points;
    for (const v of [p, q, s, p, s, t]) {
      this.pos.push(...v);
      this.color.push(r, g, b);
    }
  }

  /** Коробка: светит во все стороны. */
  box([x, y, z]: V3, [w, h, d]: V3, angle: number, tint: number, power = 1): void {
    const [s, c] = [Math.sin(angle), Math.cos(angle)];
    const at = (u: number, v: number, n: number): V3 => [x + (u * w * c + n * d * s) / 2, y + (v * h) / 2, z + (-u * w * s + n * d * c) / 2];
    const faces: [V3, V3, V3, V3][] = [
      [at(-1, 1, 1), at(1, 1, 1), at(1, 1, -1), at(-1, 1, -1)],
      [at(-1, -1, 1), at(1, -1, 1), at(1, 1, 1), at(-1, 1, 1)],
      [at(1, -1, -1), at(-1, -1, -1), at(-1, 1, -1), at(1, 1, -1)],
      [at(1, -1, 1), at(1, -1, -1), at(1, 1, -1), at(1, 1, 1)],
      [at(-1, -1, -1), at(-1, -1, 1), at(-1, 1, 1), at(-1, 1, -1)],
    ];
    for (const f of faces) this.quad(f, tint, power);
  }

  get empty(): boolean {
    return this.pos.length === 0;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.color, 3));
    return g;
  }
}

/** Крыша над дорогой: в видах сверху она исчезает, когда машина под ней. */
interface Roof {
  path: string;
  from: number;
  to: number;
  meshes: THREE.Mesh[];
  materials: THREE.Material[];
}
/** За столько метров до крыши она начинает таять и как быстро, 1/с. */
const ROOF_LEAD = 24;
const ROOF_RATE = 7;

export abstract class ReliefWorld extends World {
  protected readonly track: Track;
  protected readonly beds: Bed[];
  protected readonly glow = new Glow();
  private readonly roofs: Roof[] = [];

  constructor(track: Track, materials: PortMaterials) {
    super(materials);
    this.track = track;
    this.beds = this.paths.flatMap(({ id, path }) => {
      const out: Bed[] = [];
      for (let s = 0; s < path.length; s += 1.5) {
        const z = this.bed(id, s, path.ground(s).z);
        if (z === null) continue;
        const p = path.at(s);
        out.push({ x: p.x, y: p.y, half: p.halfWidth, z });
      }
      return out;
    });
  }

  protected get paths(): { id: string; path: Path }[] {
    return [{ id: MAIN, path: this.track.main }, ...this.track.branches];
  }

  /** Высота земли под дорогой высотой z. null — под этим местом земля сама по себе: мост или виадук. */
  protected bed(_path: string, _s: number, z: number): number | null {
    return z;
  }

  /** Земля вдали от дороги, d — метры до её края. */
  protected abstract wild(x: number, y: number, d: number): number;

  /** Цвет земли. up — насколько грань смотрит вверх, 0–1. */
  protected abstract soil(c: THREE.Color, x: number, y: number, h: number, up: number, d: number): void;

  /** На сколько метров от дороги земля ещё держит её высоту и где уже своя. */
  protected readonly shoulder: readonly [number, number] = [1.5, 26];

  /** Метры до края ближайшей дороги и высота, которую она здесь задаёт. */
  protected near(x: number, y: number): { d: number; z: number } {
    let d = Infinity;
    let sum = 0;
    let weight = 0;
    let low = 0;
    for (const p of this.beds) {
      const [dx, dy] = [p.x - x, p.y - y];
      const square = dx * dx + dy * dy;
      if (square > 75 * 75) continue;
      const out = Math.sqrt(square) - p.half;
      if (out < d) {
        d = out;
        low = p.z;
      }
      // Ближняя дорога решает почти всё: между двумя склон идёт плавно от одной к другой.
      const w = 1 / Math.max(0.6, out) ** 4;
      sum += w * p.z;
      weight += w;
    }
    return { d, z: d < 1 ? low : weight > 0 ? sum / weight : 0 };
  }

  protected land(x: number, y: number): { h: number; d: number } {
    const { d, z } = this.near(x, y);
    if (d < this.shoulder[0]) return { h: z - 0.4, d };
    const k = smoothstep(this.shoulder[0], this.shoulder[1], d);
    return { h: (z - 0.12) * (1 - k) + this.wild(x, y, d) * k, d };
  }

  /** Земля сеткой: у дороги она под полотном, дальше своя. */
  protected buildLand(material: THREE.Material, margin = MARGIN): void {
    const xs = this.beds.map((p) => p.x);
    const ys = this.beds.map((p) => p.y);
    const [x0, y0] = [Math.floor((Math.min(...xs) - margin) / GRID), Math.floor((Math.min(...ys) - margin) / GRID)];
    const nx = Math.ceil((Math.max(...xs) + margin) / GRID) - x0 + 1;
    const ny = Math.ceil((Math.max(...ys) + margin) / GRID) - y0 + 1;
    const random = seeded(77);
    const points: V3[] = [];
    const far: number[] = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x = (x0 + i + (random() - 0.5) * 0.5) * GRID;
        const y = (y0 + j + (random() - 0.5) * 0.5) * GRID;
        const { h, d } = this.land(x, y);
        points.push([x, h, -y]);
        far.push(d);
      }
    }
    const chunks = new Map<string, { pos: number[]; normal: number[]; color: number[]; uv: number[] }>();
    const c = new THREE.Color();
    const [a, b] = [new THREE.Vector3(), new THREE.Vector3()];
    const face = (i: number, j: number, k: number): void => {
      const [p, q, r] = [points[i], points[j], points[k]];
      const [mx, my, mz] = [0, 1, 2].map((n) => (p[n] + q[n] + r[n]) / 3);
      const key = `${Math.floor(mx / LAND_CELL)},${Math.floor(mz / LAND_CELL)}`;
      let chunk = chunks.get(key);
      if (!chunk) chunks.set(key, (chunk = { pos: [], normal: [], color: [], uv: [] }));
      a.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      b.set(r[0] - p[0], r[1] - p[1], r[2] - p[2]);
      a.cross(b).normalize();
      this.soil(c, mx, -mz, my, a.y, (far[i] + far[j] + far[k]) / 3);
      for (const v of [p, q, r]) {
        chunk.pos.push(...v);
        chunk.normal.push(a.x, a.y, a.z);
        chunk.color.push(c.r, c.g, c.b);
        chunk.uv.push((v[0] + v[1] * 0.4) / 9, (v[2] + v[1]) / 9);
      }
    };
    for (let j = 0; j + 1 < ny; j++) {
      for (let i = 0; i + 1 < nx; i++) {
        const k = j * nx + i;
        // Полностью под дорогой земли не видно.
        if ([k, k + 1, k + nx, k + nx + 1].every((n) => far[n] < -GRID)) continue;
        if ((i + j) % 2) {
          face(k, k + 1, k + nx + 1);
          face(k, k + nx + 1, k + nx);
        } else {
          face(k, k + 1, k + nx);
          face(k + 1, k + nx + 1, k + nx);
        }
      }
    }
    for (const chunk of chunks.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(chunk.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(chunk.normal, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(chunk.color, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(chunk.uv, 2));
      this.mesh(g, material, true);
    }
  }

  /** Лента вдоль пути между двумя краями: offset(s) — сдвиг вправо, drop — на сколько она ниже дороги. */
  private strip(sheet: Sheet, path: Path, from: number, to: number, left: (s: number) => readonly [offset: number, h: number], right: (s: number) => readonly [offset: number, h: number]): void {
    const { pos, index } = sheet;
    const cliffs = path.profile?.cliffs.map((c) => c.at).filter((at) => at > from && at < to) ?? [];
    const stops = [from, ...cliffs, to];
    for (let part = 0; part + 1 < stops.length; part++) {
      const [a, b] = [stops[part], stops[part + 1]];
      const n = Math.max(1, Math.round(b - a));
      for (let i = 0; i <= n; i++) {
        // У обрыва последняя точка ещё наверху.
        const s = i === n && part + 2 < stops.length ? b - 1e-4 : a + ((b - a) * i) / n;
        for (const [offset, h] of [left(s), right(s)]) {
          const p = path.spot(s, offset);
          pos.push(p.x, p.z + h, -p.y);
        }
        const k = pos.length / 3 - 2;
        if (i > 0) index.push(k - 2, k - 1, k, k - 1, k + 1, k);
      }
    }
  }

  /** Обочина и асфальт. Главный путь лежит чуть ниже ветки: на развилке ленты перекрываются. */
  protected buildRoad(routes: readonly Route[], verge: THREE.Material, beyond = 1.4): void {
    const asphalt: Sheet = { pos: [], index: [] };
    const soil: Sheet = { pos: [], index: [] };
    this.paths.forEach(({ path }, i) => {
      const over = i * 0.004;
      for (const side of [-1, 1]) {
        const inner = (s: number) => [side * (path.at(s).paved - 0.3), -0.004] as const;
        const outer = (s: number) => [side * path.at(s).halfWidth, -0.02] as const;
        const foot = (s: number) => [side * (path.at(s).halfWidth + beyond), -0.55] as const;
        const [a, b] = side > 0 ? [inner, outer] : [outer, inner];
        this.strip(soil, path, 0, path.length, a, b);
        const [c, d] = side > 0 ? [outer, foot] : [foot, outer];
        this.strip(soil, path, 0, path.length, c, d);
      }
      // Поперёк дорога из нескольких полос: на подъёме в повороте одна широкая лежала бы неровно.
      for (let k = 0; k < LANES; k++) {
        const at = (n: number) => (s: number) => [path.at(s).paved * ((n * 2) / LANES - 1), 0.02 + over] as const;
        this.strip(asphalt, path, 0, path.length, at(k), at(k + 1));
      }
    });
    this.mesh(withWorldUv(flat(soil.pos, soil.index), 9), verge);
    this.mesh(withWorldUv(flat(asphalt.pos, asphalt.index), TILE.road), this.surface.road);
    this.buildRubber(this.track, routes);
  }

  /** Точки борта: направление вдоль стены и высота дороги у него. */
  protected edges({ points, closed, feet }: Wall): Edge[] {
    const n = points.length;
    return points.map((p, i) => {
      const a = points[closed ? (i + n - 1) % n : Math.max(0, i - 1)];
      const b = points[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: p.x, y: p.y, tx: (b.x - a.x) / len, ty: (b.y - a.y) / len, z: feet[i] };
    });
  }

  /** Протянуть сечение вдоль борта. skip — где борта нет. */
  protected fence(wall: Wall, section: Section, tint: (part: number, i: number) => Tint, tall = false, skip: (p: Edge) => boolean = () => false): void {
    const line = this.edges(wall);
    const at = (p: Edge, [inset, h]: readonly [number, number]): V3 => [p.x + p.ty * inset, p.z + h, -(p.y - p.tx * inset)];
    for (let i = 0; i < line.length - (wall.closed ? 0 : 1); i++) {
      const [a, b] = [line[i], line[(i + 1) % line.length]];
      if (Math.abs(a.z - b.z) > DROP || skip(a)) continue;
      const slot = this.slot(a.x, a.y, tall || wall.level === 1);
      for (let k = 0; k + 1 < section.length; k++) slot.quad(at(a, section[k]), at(b, section[k]), at(b, section[k + 1]), at(a, section[k + 1]), tint(k, i));
    }
  }

  /** Точки вдоль борта через равные промежутки. */
  protected *posts(wall: Wall, step: number): Generator<Edge> {
    const line = this.edges(wall);
    let left = step / 2;
    for (let i = 0; i < line.length - (wall.closed ? 0 : 1); i++) {
      const [a, b] = [line[i], line[(i + 1) % line.length]];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (Math.abs(a.z - b.z) > DROP) continue;
      for (; left <= len; left += step) {
        const t = left / len;
        yield { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, tx: a.tx, ty: a.ty, z: a.z + (b.z - a.z) * t };
      }
      left -= len;
    }
  }

  /**
   * Тело вдоль пути из сечений в его координатах: [сдвиг вправо, высота над дорогой]. Сечение
   * идёт по часовой стрелке, если смотреть по ходу. shape может меняться с метром.
   */
  protected along(to: Model, path: Path, from: number, until: number, step: number, shape: (s: number) => readonly (readonly [number, number])[], tint: Tint | ((k: number) => Tint), caps = true): Model {
    const n = Math.max(1, Math.round((until - from) / step));
    const pick = typeof tint === "function" ? tint : () => tint;
    const ring = (s: number): V3[] =>
      shape(s).map(([o, h]) => {
        const p = path.spot(s, o);
        return [p.x, p.z + h, -p.y];
      });
    let last = ring(from);
    if (caps) for (let i = 1; i + 1 < last.length; i++) to.tri(last[0], last[i], last[i + 1], pick(i));
    for (let k = 1; k <= n; k++) {
      const next = ring(from + ((until - from) * k) / n);
      for (let i = 0; i < next.length; i++) {
        const j = (i + 1) % next.length;
        to.quad(last[j], last[i], next[i], next[j], pick(i));
      }
      last = next;
    }
    if (caps) for (let i = 1; i + 1 < last.length; i++) to.tri(last[0], last[i + 1], last[i], pick(i));
    return to;
  }

  /** Участок ветки, где до главной дороги от борта до борта не меньше gap метров. */
  protected apart({ path }: TrackBranch, gap: number): { from: number; to: number } {
    const { main } = this.track;
    const free = (s: number): boolean => {
      const p = path.at(s);
      const q = main.project(p.x, p.y);
      return q.distance - main.at(q.s).halfWidth - p.halfWidth > gap;
    };
    let [from, to] = [0, path.length];
    while (from < to && !free(from)) from += 1;
    while (to > from && !free(to)) to -= 1;
    return { from: Math.ceil(from), to: Math.floor(to) };
  }

  /** Крыша над участком пути. */
  protected roof(path: string, from: number, to: number, model: Model): void {
    const material = this.materials.low.clone();
    this.own.push(material);
    this.roofs.push({ path, from, to, meshes: [this.mesh(model.build(), material, true)], materials: [material] });
  }

  /** Крыша, под которой едет машина игрока, тает. ортогональные виды смотрят сверху, вид сзади — изнутри. */
  override cover(at: { path: string; s: number }, above: boolean, frameSeconds: number): void {
    const k = 1 - Math.exp(-ROOF_RATE * frameSeconds);
    for (const { path, from, to, meshes, materials } of this.roofs) {
      const branch = this.track.branches.find((b) => b.id === path);
      // На главном пути перед развилкой машина ещё не выбрала дорогу, но крышу уже видно.
      const s = at.path === path ? at.s : at.path === MAIN && branch ? at.s - branch.from : -Infinity;
      const inside = at.path === path && s > from - ROOF_LEAD && s < to + 4;
      const goal = above && inside ? 0 : 1;
      for (const m of materials) {
        m.opacity += (goal - m.opacity) * k;
        if (Math.abs(goal - m.opacity) < 0.01) m.opacity = goal;
        m.transparent = m.opacity < 1;
        m.depthWrite = m.opacity === 1;
      }
      for (const mesh of meshes) mesh.visible = materials[0].opacity > 0;
    }
  }
}
