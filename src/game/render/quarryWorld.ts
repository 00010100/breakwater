import * as THREE from "three";
import { seeded } from "../ai/random";
import type { Route } from "../ai/route";
import type { PropDef } from "../content/types";
import type { Path, Vec2 } from "../sim/spline";
import type { Track } from "../sim/track";
import { area, flat } from "./geometry";
import type { PortMaterials } from "./materials";
import { blocks, boulder, chevron, conveyor, crusher, dumper, excavator, heap, shrub, STONE, tyres } from "./quarryKit";
import { placed, type V3 } from "./shapes";
import { dirtTile, fbm, noise, smoothstep } from "./textures";
import { alongWall, CELL, everyMetres, PAINT, TILE, withWorldUv, World } from "./world";

/** Шаг сетки рельефа и сколько его видно за дорогой, метры. */
const GRID = 2.5;
const MARGIN = 84;
/** Уступы: ширина, высота и какую часть ширины занимает площадка перед стеной. */
const BENCH = { run: 6.6, height: 5.1, shelf: 0.6 };
/** Откуда за бортом земля начинает подниматься. */
const FOOT = 1.2;
const LAKE = { x: -9, y: 62, rx: 15, ry: 19, depth: 2.6, level: -0.75 };

/** Сколько места вокруг предмета держать ровным. */
const FLAT: Partial<Record<PropDef["kind"], number>> = { crusher: 17, conveyor: 10, excavator: 6, dumper: 5.5, blocks: 6, container: 7, truck: 7 };

interface Spot extends Vec2 {
  r: number;
}

/**
 * Карьер: дорога по дну, вокруг поднимаются уступы. Высота нигде не больше
 * расстояния до дороги, поэтому склон машину от камеры не закрывает.
 */
export class QuarryWorld extends World {
  private readonly spots: readonly Spot[];
  private readonly roads: readonly { x: number; y: number; half: number }[];
  private readonly dirt: THREE.DataTexture;
  private readonly rock: THREE.MeshLambertMaterial;

  constructor(track: Track, routes: readonly Route[], materials: PortMaterials) {
    super(materials);
    this.spots = track.def.props.map((p) => ({ x: p.x, y: p.y, r: FLAT[p.kind] ?? 3 }));
    this.roads = [track.main, ...track.branches.map((b) => b.path)].flatMap((path) => {
      const out = [];
      for (let s = 0; s < path.length; s += 1.5) {
        const p = path.at(s);
        out.push({ x: p.x, y: p.y, half: p.halfWidth });
      }
      return out;
    });
    this.dirt = dirtTile();
    this.rock = new THREE.MeshLambertMaterial({ map: this.dirt, vertexColors: true });
    const verge = new THREE.MeshLambertMaterial({ map: this.dirt, color: 0xb98f60 });
    this.own.push(this.rock, verge);

    this.buildRelief();
    this.buildRoad(track, routes, verge);
    this.buildEdges(track);
    this.buildMarkings(track);
    for (const p of track.def.props) this.place(p);
    this.scatter();
    this.flush();
    for (const strip of track.strips) this.buildStrip(track, strip);

    const lake = new THREE.CircleGeometry(1, 40).rotateX(-Math.PI / 2).scale(LAKE.rx + 3, 1, LAKE.ry + 3);
    this.mesh(lake.translate(LAKE.x, LAKE.level, -LAKE.y), materials.water);
  }

  override dispose(): void {
    super.dispose();
    this.dirt.dispose();
  }

  /** Метры от точки до края дороги. Минус — точка на дороге. */
  private outside(x: number, y: number): number {
    let best = Infinity;
    for (const p of this.roads) {
      const dx = p.x - x;
      const dy = p.y - y;
      // Сначала дешёвая проверка: далёкие точки корня не стоят.
      const reach = best + p.half;
      if (dx * dx + dy * dy > reach * reach) continue;
      best = Math.min(best, Math.hypot(dx, dy) - p.half);
    }
    return best;
  }

  /** Высота земли. */
  private height(x: number, y: number, outside: number): number {
    let d = outside - FOOT;
    for (const p of this.spots) d = Math.min(d, Math.hypot(p.x - x, p.y - y) - p.r);
    if (d <= 0) return 0;
    const pond = Math.hypot((x - LAKE.x) / LAKE.rx, (y - LAKE.y) / LAKE.ry);
    const shore = smoothstep(1.45, 1.05, pond);
    if (shore > 0 && outside > 4) return -LAKE.depth * smoothstep(1.12, 0.82, pond) + (fbm(x / 7, y / 7, 3) - 0.5) * 0.5 * shore;
    const rough = fbm(x / 9 + 40, y / 9 + 40, 3);
    // Гребни между шпильками: невысокий отвал.
    const bank = d * 0.55 * (0.35 + rough);
    const k = Math.floor(d / BENCH.run);
    const f = d / BENCH.run - k;
    const step = (k + smoothstep(BENCH.shelf, 1, f)) * BENCH.height;
    const limit = 6 + 13 * smoothstep(0.3, 0.7, noise(x / 46 + 9, y / 46 + 9));
    return Math.min(Math.max(Math.min(bank, 2.6), Math.min(step, limit)) + (rough - 0.5) * Math.min(1, d / 5) * 0.8, d * 0.95);
  }

  /** Белый камень на западе, охра везде остальное. */
  private white(x: number, y: number): number {
    return smoothstep(-52, -66, x + (noise(x / 14, y / 14) - 0.5) * 16);
  }

  private buildRelief(): void {
    const xs = this.roads.map((p) => p.x);
    const ys = this.roads.map((p) => p.y);
    const x0 = Math.floor((Math.min(...xs) - MARGIN) / GRID);
    const y0 = Math.floor((Math.min(...ys) - MARGIN) / GRID);
    const nx = Math.ceil((Math.max(...xs) + MARGIN) / GRID) - x0 + 1;
    const ny = Math.ceil((Math.max(...ys) + MARGIN) / GRID) - y0 + 1;
    const random = seeded(77);
    const points: V3[] = [];
    const far: number[] = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        // Узлы сдвинуты: по прямым рядам не видно, что это сетка.
        const x = (x0 + i + (random() - 0.5) * 0.5) * GRID;
        const y = (y0 + j + (random() - 0.5) * 0.5) * GRID;
        const d = this.outside(x, y);
        far.push(d);
        points.push([x, d <= 0 ? -0.03 : this.height(x, y, d) - 0.03, -y]);
      }
    }
    interface Chunk {
      pos: number[];
      normal: number[];
      color: number[];
      uv: number[];
    }
    const chunks = new Map<string, Chunk>();
    const c = new THREE.Color();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const face = (p: V3, q: V3, r: V3): void => {
      const mx = (p[0] + q[0] + r[0]) / 3;
      const mz = (p[2] + q[2] + r[2]) / 3;
      const my = (p[1] + q[1] + r[1]) / 3;
      const key = `${Math.floor(mx / CELL)},${Math.floor(mz / CELL)}`;
      let chunk = chunks.get(key);
      if (!chunk) chunks.set(key, (chunk = { pos: [], normal: [], color: [], uv: [] }));
      a.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      b.set(r[0] - p[0], r[1] - p[1], r[2] - p[2]);
      a.cross(b).normalize();
      this.shade(c, mx, -mz, my, a.y);
      for (const v of [p, q, r]) {
        chunk.pos.push(...v);
        chunk.normal.push(a.x, a.y, a.z);
        chunk.color.push(c.r, c.g, c.b);
        // На стенах рисунок идёт по высоте, иначе он растянется.
        chunk.uv.push((v[0] + v[1] * 0.4) / 9, (v[2] + v[1]) / 9);
      }
    };
    for (let j = 0; j + 1 < ny; j++) {
      for (let i = 0; i + 1 < nx; i++) {
        const k = j * nx + i;
        const corners = [k, k + 1, k + nx + 1, k + nx];
        if (corners.every((n) => far[n] < -GRID)) continue;
        const [p, q, r, s] = corners.map((n) => points[n]);
        if ((i + j) % 2) {
          face(p, q, r);
          face(p, r, s);
        } else {
          face(p, q, s);
          face(q, r, s);
        }
      }
    }
    for (const chunk of chunks.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(chunk.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(chunk.normal, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(chunk.color, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(chunk.uv, 2));
      this.mesh(g, this.rock, true);
    }
  }

  /** Цвет камня: на стенах слои по высоте, на площадках песок. */
  private shade(c: THREE.Color, x: number, y: number, h: number, up: number): void {
    const white = this.white(x, y);
    const layer = Math.sin(h * 2.3 + noise(x / 11, y / 11) * 3);
    const spot = 0.93 + 0.14 * noise(x / 3.1 + 5, y / 3.1 + 5);
    if (up < 0.8) {
      c.setHex(layer > 0.35 ? STONE.sand : layer < -0.45 ? STONE.brown : STONE.ochre);
      c.lerp(new THREE.Color(layer > 0 ? STONE.white : STONE.whiteDark), white);
    } else {
      c.setHex(h < -0.5 ? 0x9d8a62 : 0xcda672);
      c.lerp(new THREE.Color(0xe3d6bd), white * 0.8);
    }
    c.multiplyScalar(spot);
  }

  private buildRoad(track: Track, routes: readonly Route[], verge: THREE.Material): void {
    const [left, right, ...islands] = track.walls;
    this.mesh(withWorldUv(area(right.points, [left.points, ...islands.map((w) => w.points)], 0), 9), verge);
    // Асфальт лежит поверх грунта, у развилок ленты перекрываются.
    const lane = (path: Path, h: number): void => {
      const pos: number[] = [];
      const index: number[] = [];
      const n = Math.round(path.length / 2);
      for (let i = 0; i <= n; i++) {
        const s = (path.length * i) / n;
        for (const side of [-1, 1]) {
          const p = path.offsetPoint(s, side * path.at(s).paved);
          pos.push(p.x, h, -p.y);
        }
        const k = i * 2;
        if (i > 0) index.push(k - 2, k - 1, k, k - 1, k + 1, k);
      }
      this.mesh(withWorldUv(flat(pos, index), TILE.road), this.materials.road);
    };
    lane(track.main, 0.02);
    for (const b of track.branches) lane(b.path, 0.022);
    this.buildRubber(track, routes);
  }

  /** Края дороги: наносы песка, колеи на обочине и гряда камней вместо борта. */
  private buildEdges(track: Track): void {
    const { paint, kit } = this;
    const random = seeded(31);
    const paths = [track.main, ...track.branches.map((b) => b.path)];
    for (const path of paths) {
      for (const side of [-1, 1]) {
        // На развилке край одной дороги лежит посреди другой, там его не рисуем.
        const free = (s: number, inset: number): boolean => {
          const at = path.offsetPoint(s, side * (path.at(s).paved - inset));
          return paths.every((p) => {
            if (p === path) return true;
            const q = p.project(at.x, at.y);
            return q.distance > p.at(q.s).paved + 0.8;
          });
        };
        const drift = (s: number): Vec2[] => {
          const { paved } = path.at(s);
          const w = 0.08 + 1.5 * smoothstep(0.42, 0.82, fbm(s / 3.7 + side * 9, path.length, 3));
          return [path.offsetPoint(s, side * (paved + 0.12)), path.offsetPoint(s, side * (paved - w))];
        };
        const step = 0.8;
        for (let s = 0; s + step <= path.length; s += step) {
          if (!free(s, 0)) continue;
          const [a, b] = drift(s);
          const [d, c] = drift(s + step);
          paint.quad([a, b, c, d], 0.047, 0xc2996a);
        }
        for (let s = 2; s < path.length - 4; s += 4.4) {
          if (free(s, 0.45)) paint.along(path, s, 3, side * (path.at(s).paved - 0.45), 0.16, 0.044, PAINT.white);
        }
        // Колеи на обочине.
        for (let s = 2; s < path.length - 6; s += 3 + random() * 2) {
          if (free(s, 0)) paint.along(path, s, 3.4, side * (path.at(s).paved + 0.9 + random() * 0.9), 0.4, 0.012, 0x8a653c);
        }
      }
    }
    const rocks = [1, 2, 3, 4, 5].map((n) => [boulder(kit, n, 0xc9a06a), boulder(kit, n + 10, STONE.white)] as const);
    let i = 0;
    for (const wall of track.walls) {
      for (const p of everyMetres(alongWall(wall, -0.95), 1.7)) {
        const pale = random() < 0.12 + this.white(p.x, p.y) * 0.8 ? 1 : 0;
        this.add(rocks[i++ % rocks.length][pale], placed(p.x, p.y, random() * 6.3, -0.1, 0.62 + random() * 0.36));
      }
    }
    // На внешней стороне крутых поворотов стрелки и шины.
    const board = chevron(kit);
    const stack = tyres(kit);
    const { main } = track;
    let last = -99;
    for (let s = 0; s < main.length; s += 1) {
      const a = main.at(s);
      const turn = Math.abs(main.at((s + 4) % main.length).curvature);
      if (turn < 1 / 24 || track.branches.some((b) => s > b.from - 8 && s < b.to + 8)) continue;
      const side = main.at((s + 4) % main.length).curvature > 0 ? -1 : 1;
      if (s - last >= 8) {
        last = s;
        const p = main.offsetPoint(s, side * (a.halfWidth + 1.9));
        // Лицом к дороге; стрелки показывают по ходу левого поворота.
        const angle = Math.atan2(a.ty, a.tx) + (side > 0 ? Math.PI : 0);
        this.add(side > 0 ? board : board.mirrored(), placed(p.x, p.y, angle));
      } else if (s % 2 === 0) {
        const p = main.offsetPoint(s, side * (a.halfWidth + 0.55));
        this.add(stack, placed(p.x, p.y));
      }
    }
  }

  /** Валуны и кусты по площадкам. */
  private scatter(): void {
    const { kit } = this;
    const random = seeded(53);
    const ochre = [21, 22, 23].map((n) => boulder(kit, n, STONE.ochre));
    const pale = [24, 25].map((n) => boulder(kit, n, STONE.white));
    const bushes = [31, 32, 33].map((n) => shrub(kit, n));
    const xs = this.roads.map((p) => p.x);
    const ys = this.roads.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs) - 50, Math.max(...xs) + 50, Math.min(...ys) - 50, Math.max(...ys) + 50];
    for (let i = 0; i < 900; i++) {
      const x = x0 + random() * (x1 - x0);
      const y = y0 + random() * (y1 - y0);
      const kind = random();
      const size = random();
      const d = this.outside(x, y);
      if (d < 3.4 || d > 48 || this.spots.some((p) => Math.hypot(p.x - x, p.y - y) < p.r - 1)) continue;
      const h = this.height(x, y, d);
      const slope = Math.abs(this.height(x + 1.2, y, d) - h) + Math.abs(this.height(x, y + 1.2, d) - h);
      if (slope > 0.9 || h < -0.4) continue;
      if (kind < 0.42) this.add(bushes[i % bushes.length], placed(x, y, size * 6, h - 0.1, 0.8 + size * 0.7));
      else {
        const list = random() < this.white(x, y) ? pale : ochre;
        this.add(list[i % list.length], placed(x, y, size * 6, h - 0.15, Math.min(0.5 + size * 1.5, d * 0.35)));
      }
    }
  }

  private place(p: PropDef): void {
    const { kit } = this;
    const at = placed(p.x, p.y, p.angle);
    switch (p.kind) {
      case "crusher":
        return this.add(crusher(kit), at, true);
      case "conveyor":
        return this.add(conveyor(kit, p.length), at, true);
      case "excavator":
        return this.add(excavator(kit), at, true);
      case "dumper":
        return this.add(dumper(kit, p.loaded), at, true);
      case "blocks":
        return this.add(blocks(kit, p.cols, p.rows, p.seed), at, true);
      case "heap":
        return this.add(heap(kit, p.radius, p.color), at, true);
      case "container":
        return this.add(kit.container(p.color, 0, 1), at);
      case "mast":
        return this.add(kit.mast(), at, true);
      case "crates":
        return this.add(kit.crates(p.seed), at);
      case "truck":
        return this.add(kit.truck(p.cab, p.load), at, true);
      default:
        throw new Error(`в карьере нет предмета «${p.kind}»`);
    }
  }
}
