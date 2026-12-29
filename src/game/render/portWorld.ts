import * as THREE from "three";
import type { ChargeStripDef, PropDef } from "../content/types";
import type { Route } from "../ai/route";
import type { Path, Vec2 } from "../sim/spline";
import { pathOf, type Track, type Wall } from "../sim/track";
import { area, flat, ribbon, type RibbonPoint } from "./geometry";
import type { PortMaterials } from "./materials";
import { PortKit, PORT_COLORS } from "./portKit";
import { type Model, placed, type V3 } from "./shapes";

const WATER_LEVEL = -2.2;
/** Клетка, по которой неподвижные предметы сливаются в один вызов отрисовки, метры. */
const CELL = 56;
/** Через сколько метров повторяются плитки двора и асфальта. */
const TILE = { ground: 12, road: 10 };

const CURB = { height: 0.72, width: 0.62 };
const STRIP = { ready: 0x27d3f5, used: 0x2f6f7c };

interface Cell {
  low: Model | null;
  tall: Model | null;
}

/** Копит разметку на земле: четырёхугольники с цветом. */
class Paint {
  private readonly pos: number[] = [];
  private readonly uv: number[] = [];
  private readonly color: number[] = [];
  private readonly index: number[] = [];
  private readonly shade = new THREE.Color();

  quad(points: readonly Vec2[], h: number, tint: number): void {
    const at = this.pos.length / 3;
    this.shade.setHex(tint);
    // Лицом вверх, в каком бы порядке ни дали точки.
    const [a, b, c, d] = points;
    const up = (c.x - a.x) * (d.y - b.y) - (c.y - a.y) * (d.x - b.x) > 0;
    for (const p of up ? points : [...points].reverse()) {
      this.pos.push(p.x, h, -p.y);
      this.uv.push(p.x / 5, p.y / 5);
      this.color.push(this.shade.r, this.shade.g, this.shade.b);
    }
    this.index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }

  /** Полоса вдоль пути: s — начало, offset — сдвиг середины вправо. */
  along(path: Path, s: number, length: number, offset: number, width: number, h: number, tint: number): void {
    this.quad(
      [
        path.offsetPoint(s, offset - width / 2),
        path.offsetPoint(s, offset + width / 2),
        path.offsetPoint(s + length, offset + width / 2),
        path.offsetPoint(s + length, offset - width / 2),
      ],
      h,
      tint,
    );
  }

  geometry(): THREE.BufferGeometry {
    const g = flat(this.pos, this.index);
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.color, 3));
    return g;
  }
}

const withWorldUv = (g: THREE.BufferGeometry, tile: number): THREE.BufferGeometry => {
  const { position } = g.attributes;
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    uv[i * 2] = position.getX(i) / tile;
    uv[i * 2 + 1] = position.getZ(i) / tile;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
};

/** Точки стены со сдвигом на дорогу (дорога справа по ходу). */
function alongWall(wall: Wall, inset: number): RibbonPoint[] {
  const pts = wall.points;
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i + n - 1) % n];
    const b = pts[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const tx = (b.x - a.x) / len;
    const ty = (b.y - a.y) / len;
    return { x: p.x + ty * inset, y: p.y - tx * inset, tx, ty };
  });
}

/** Точки через равные промежутки вдоль замкнутой линии. */
function* everyMetres(points: readonly RibbonPoint[], step: number): Generator<RibbonPoint> {
  let left = step / 2;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    while (left <= len) {
      const t = left / len;
      yield {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        tx: (b.x - a.x) / len,
        ty: (b.y - a.y) / len,
      };
      left += step;
    }
    left -= len;
  }
}

/** Порт вокруг трассы: двор, вода, дорога, борта, разметка и постройки. */
export class PortWorld {
  readonly group = new THREE.Group();
  readonly materials: PortMaterials;
  private readonly kit: PortKit;
  private readonly cells = new Map<string, Cell>();
  private readonly paint = new Paint();
  private readonly strips = new Map<string, { material: THREE.MeshBasicMaterial; phase: number }>();
  private readonly shoreLine: Vec2[];

  constructor(track: Track, routes: readonly Route[], materials: PortMaterials) {
    this.materials = materials;
    this.kit = new PortKit(materials.atlas);
    this.shoreLine = this.buildGround(track);
    this.buildRoad(track, routes);
    this.buildInnerCurbs(track);
    this.buildOuterBarriers(track);
    this.buildQuay();
    this.buildMarkings(track);
    for (const p of track.def.props) this.place(p);
    this.flush();
    for (const strip of track.strips) this.buildStrip(track, strip);
  }

  /** Пройденные на этом круге полосы гаснут, остальные переливаются по ходу движения. */
  update(used: readonly string[], frameSeconds: number): void {
    const { time } = this.materials.uniforms;
    time.value += frameSeconds;
    for (const [id, strip] of this.strips) {
      strip.material.color.setHex(used.includes(id) ? STRIP.used : STRIP.ready);
      const beat = used.includes(id) ? 0 : 0.5 + 0.5 * Math.sin(time.value * 5 + strip.phase);
      strip.material.opacity = 0.8 + 0.2 * beat;
    }
  }

  private mesh(geometry: THREE.BufferGeometry, material: THREE.Material, casts = false): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = casts;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    return mesh;
  }

  /** Слить предмет с остальными в его клетке карты. */
  private add(model: Model, matrix: THREE.Matrix4, tall = false): void {
    const key = `${Math.floor(matrix.elements[12] / CELL)},${Math.floor(matrix.elements[14] / CELL)}`;
    let cell = this.cells.get(key);
    if (!cell) this.cells.set(key, (cell = { low: null, tall: null }));
    const slot = tall ? "tall" : "low";
    (cell[slot] ??= this.kit.model()).merge(model, matrix);
  }

  private flush(): void {
    for (const cell of this.cells.values()) {
      if (cell.low) this.mesh(cell.low.build(), this.materials.low, true);
      if (cell.tall) this.mesh(cell.tall.build(), this.materials.tall, true);
    }
    this.cells.clear();
    this.mesh(this.paint.geometry(), this.materials.paint).renderOrder = 2;
  }

  private buildGround(track: Track): Vec2[] {
    const water = this.mesh(
      new THREE.PlaneGeometry(1600, 1600).rotateX(-Math.PI / 2).translate(0, WATER_LEVEL, 0),
      this.materials.water,
    );
    water.updateMatrix();

    const { from, to, margin, beyond } = track.def.shore;
    const shore: Vec2[] = [];
    for (let s = from; s <= to; s += 4) {
      shore.push(track.main.offsetPoint(s, track.main.at(s).halfWidth + margin));
    }
    shore.push(...beyond);
    const first = shore[0];
    const last = shore[shore.length - 1];
    const coast = [{ x: first.x + 12, y: first.y + 500 }, ...shore, { x: last.x + 500, y: last.y + 20 }];
    const land = [...coast, { x: last.x + 500, y: first.y + 500 }];
    this.mesh(withWorldUv(area(land, [], 0), TILE.ground), this.materials.ground);
    return coast;
  }

  /** Стенка причала с кранцами, край и швартовные тумбы. */
  private buildQuay(): void {
    const { kit } = this;
    const { concrete, dark } = PORT_COLORS;
    const line = this.shoreLine;
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i];
      const b = line[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      // Дальние прямые концы берега режем на куски: иначе они не попадут в клетки.
      const parts = Math.min(24, Math.ceil(len / 12));
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      for (let k = 0; k < parts; k++) {
        const at = (t: number): Vec2 => ({ x: a.x + ((b.x - a.x) * t) / parts, y: a.y + ((b.y - a.y) * t) / parts });
        const m = at(k + 0.5);
        const l = len / parts;
        const wall = kit.model();
        // Местный +z смотрит вправо от хода, то есть на воду.
        wall.quad([-l / 2, WATER_LEVEL, 0], [l / 2, WATER_LEVEL, 0], [l / 2, 0.02, 0], [-l / 2, 0.02, 0], 0x8a8175);
        wall.box(l + 0.02, 0.24, 0.7, concrete, [0, 0.1, -0.3]);
        this.add(wall, placed(m.x, m.y, angle));
      }
    }
    const near = line.slice(1, -1);
    const pts: RibbonPoint[] = near.map((p, i) => {
      const q = near[Math.min(near.length - 1, i + 1)];
      const o = near[Math.max(0, i - 1)];
      const len = Math.hypot(q.x - o.x, q.y - o.y);
      return { ...p, tx: (q.x - o.x) / len, ty: (q.y - o.y) / len };
    });
    const bollard = kit.bollard();
    const tyre = kit
      .model()
      .cylinder(0.75, 0.75, 0.4, 12, dark, [0, -0.9, 0.25], "z")
      .cylinder(0.32, 0.32, 0.42, 8, 0x8a8175, [0, -0.9, 0.26], "z");
    let i = 0;
    for (const p of everyMetres(pts, 7)) {
      // Замыкающий отрезок ломаной идёт через весь порт, там причала нет.
      if (!pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 13)) continue;
      const angle = Math.atan2(p.ty, p.tx);
      const inset = i++ % 2 ? null : bollard;
      if (inset) this.add(inset, placed(p.x - p.ty * 1.3, p.y + p.tx * 1.3, angle));
      this.add(tyre, placed(p.x, p.y, angle));
    }
    // Жёлтая линия вдоль края.
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      const shift = (p: RibbonPoint, d: number): Vec2 => ({ x: p.x - p.ty * d, y: p.y + p.tx * d });
      this.paint.quad([shift(a, 2.6), shift(a, 2.4), shift(b, 2.4), shift(b, 2.6)], 0.03, 0xf0b21f);
    }
  }

  private buildRoad(track: Track, routes: readonly Route[]): void {
    const [left, right, ...islands] = track.walls;
    const road = area(right.points, [left.points, ...islands.map((w) => w.points)], 0.02);
    this.mesh(withWorldUv(road, TILE.road), this.materials.road);
    this.buildRubber(track, routes);
  }

  /** Накатанные следы шин вдоль гоночных линий. */
  private buildRubber(track: Track, routes: readonly Route[]): void {
    const pos: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    const strip = (line: readonly Vec2[], shift: number, width: number, phase: number) => {
      const base = pos.length / 3;
      let s = phase;
      line.forEach((p, i) => {
        const a = line[Math.max(0, i - 1)];
        const b = line[Math.min(line.length - 1, i + 1)];
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const nx = (b.y - a.y) / len;
        const ny = -(b.x - a.x) / len;
        if (i > 0) s += Math.hypot(p.x - line[i - 1].x, p.y - line[i - 1].y);
        for (const [side, u] of [[-1, 0], [1, 1]]) {
          const d = shift + (side * width) / 2;
          pos.push(p.x + nx * d, 0.03, -(p.y + ny * d));
          uv.push(u, s / 14);
        }
        if (i > 0) {
          const k = base + i * 2;
          index.push(k - 2, k - 1, k, k - 1, k + 1, k);
        }
      });
    };
    for (const route of routes) {
      const branch = track.branches.find((b) => b.id === route.id);
      // Ветку рисуем только там, где она отходит: общий участок уже накатан.
      const from = branch ? branch.from - 12 : 0;
      const to = branch ? branch.from + branch.path.length + 12 : route.length;
      const line: Vec2[] = [];
      for (let r = from; r <= to; r += 2) line.push(route.point(r, route.ideal(r)));
      if (!branch) line.push(line[0]);
      for (const [shift, width] of [[-0.8, 0.5], [0.8, 0.5], [-2.1, 0.4], [1.9, 0.35], [0, 3.4]]) strip(line, shift, width, shift * 3);
    }
    const g = flat(pos, index);
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    this.mesh(g, this.materials.rubber).renderOrder = 1;
  }

  /** Внутренние борта и острова: низкий бетон с косыми полосами. */
  private buildInnerCurbs(track: Track): void {
    const { hazard } = this.materials.atlas;
    const { concrete } = PORT_COLORS;
    const { height: h, width: w } = CURB;
    for (const wall of track.walls) {
      if (wall.id === "right") continue;
      const face = alongWall(wall, 0);
      const back = alongWall(wall, -w);
      face.forEach((a, i) => {
        const j = (i + 1) % face.length;
        const b = face[j];
        const p = back[i];
        const q = back[j];
        const half = (hazard.u1 - hazard.u0) / 2;
        const u0 = hazard.u0 + (i % 2) * half;
        const m = this.kit.model();
        const o = a;
        const v = (c: Vec2, y: number): V3 => [c.x - o.x, y, -(c.y - o.y)];
        // Скос у дороги: грань с полосами смотрит немного вверх и видна камере.
        const lean = 0.16;
        const up = (c: Vec2, d: Vec2): Vec2 => ({ x: c.x + (d.x - c.x) * (lean / w), y: c.y + (d.y - c.y) * (lean / w) });
        m.quad(v(a, 0), v(b, 0), v(up(b, q), h), v(up(a, p), h), 0xffffff, { ...hazard, u0, u1: u0 + half });
        m.quad(v(up(a, p), h), v(up(b, q), h), v(q, h), v(p, h), concrete);
        m.quad(v(q, 0), v(p, 0), v(p, h), v(q, h), concrete);
        this.add(m, placed(o.x, o.y));
      });
    }
  }

  /** Внешний борт: бетонный цоколь и оранжевые барьеры на нём, у воды ещё перила. */
  private buildOuterBarriers(track: Track): void {
    const { kit } = this;
    const { concrete, steel, bollard } = PORT_COLORS;
    const wall = track.walls.find((x) => x.id === "right")!;
    const face = alongWall(wall, 0);
    const back = alongWall(wall, -0.7);
    face.forEach((a, i) => {
      const j = (i + 1) % face.length;
      const v = (c: Vec2, y: number): V3 => [c.x - a.x, y, -(c.y - a.y)];
      const m = kit.model();
      m.quad(v(a, 0), v(face[j], 0), v(face[j], 0.24), v(a, 0.24), concrete);
      m.quad(v(a, 0.24), v(face[j], 0.24), v(back[j], 0.24), v(back[i], 0.24), concrete);
      this.add(m, placed(a.x, a.y));
    });
    const barrier = kit.plasticBarrier();
    for (const p of everyMetres(alongWall(wall, -0.36), 3.1)) {
      this.add(barrier, placed(p.x, p.y, Math.atan2(p.ty, p.tx), 0.2));
    }
    const nearWater = (p: Vec2) => this.shoreLine.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 11);
    const post = kit.model().box(0.12, 1.15, 0.12, steel, [0, 0.58, 0]);
    const rail = kit.model().box(3.12, 0.08, 0.08, steel, [0, 1.12, 0]).box(3.12, 0.06, 0.06, steel, [0, 0.66, 0]);
    const pillar = kit.model().box(0.7, 1.1, 0.7, bollard, [0, 0.55, 0], 0.1).box(0.8, 0.14, 0.8, concrete, [0, 1.15, 0], 0.04);
    let i = 0;
    for (const p of everyMetres(alongWall(wall, -1.7), 3.1)) {
      if (!nearWater(p)) continue;
      const at = placed(p.x, p.y, Math.atan2(p.ty, p.tx));
      this.add(i % 6 === 0 ? pillar : post, at);
      this.add(rail, at);
      i++;
    }
  }

  private buildMarkings(track: Track): void {
    const { paint } = this;
    const white = 0xe9e6df;
    const yellow = 0xf0b21f;
    for (const wall of track.walls) {
      const inner = alongWall(wall, 1.15);
      const outer = alongWall(wall, 0.97);
      inner.forEach((a, i) => {
        const j = (i + 1) % inner.length;
        paint.quad([a, inner[j], outer[j], outer[i]], 0.045, white);
      });
      // Жёлтые метки между белой линией и бортом.
      const near = alongWall(wall, 0.18);
      const far = alongWall(wall, 0.72);
      for (let i = 0; i < near.length; i += 2) {
        const j = (i + 1) % near.length;
        paint.quad([far[i], far[j], near[j], near[i]], 0.04, yellow);
      }
    }

    // Прерывистая осевая: по главному пути, кроме узкой короткой ветки.
    const { main } = track;
    for (let s = 14; s < main.length - 6; s += 9) {
      if (track.branches.some((b) => s > b.from - 4 && s < b.to)) continue;
      paint.along(main, s, 3, 0, 0.18, 0.045, white);
    }
    // Стрелки по ходу движения.
    for (const s of [24, 100, 232, 300, 545, 610, 660]) {
      for (const k of [0, 1.7]) {
        for (const side of [-1, 1]) {
          const o = -main.at(s).halfWidth * 0.45;
          paint.quad(
            [
              main.offsetPoint(s + k, o + side * 1.1),
              main.offsetPoint(s + k + 0.7, o + side * 1.1),
              main.offsetPoint(s + k + 1.9, o),
              main.offsetPoint(s + k + 1.2, o),
            ],
            0.045,
            white,
          );
        }
      }
    }
    // Клетчатая линия финиша.
    const half = main.at(0).halfWidth - 1.15;
    for (let row = 0; row < 3; row++) {
      for (let k = 0; k < half * 2 - 0.5; k++) {
        const dark = (row + k) % 2 === 0;
        paint.along(main, row - 1.5, 1, -half + k + 0.5, 1, dark ? 0.05 : 0.046, dark ? 0x24262a : white);
      }
    }
    // Места на старте.
    for (const slot of track.def.grid) {
      const front = slot.at + 2.9;
      paint.along(main, front, 0.2, slot.offset, 2.7, 0.045, white);
      for (const side of [-1, 1]) paint.along(main, front - 1.6, 1.6, slot.offset + side * 1.25, 0.2, 0.045, white);
    }
  }

  /** Полоса подзарядки: шевроны по ходу движения. */
  private buildStrip(track: Track, strip: ChargeStripDef): void {
    const path = pathOf(track, strip.path);
    const pos: number[] = [];
    const index: number[] = [];
    const half = strip.width / 2;
    const depth = 1.5;
    const thick = 1.3;
    for (let s = strip.from; s + depth + thick <= strip.to; s += 3.2) {
      const i = pos.length / 3;
      const add = (ds: number, off: number) => {
        const p = path.offsetPoint(s + ds, strip.offset + off);
        pos.push(p.x, 0.055, -p.y);
      };
      add(0, -half);
      add(depth, 0);
      add(0, half);
      add(thick, -half);
      add(depth + thick, 0);
      add(thick, half);
      index.push(i, i + 1, i + 3, i + 1, i + 4, i + 3, i + 1, i + 2, i + 4, i + 2, i + 5, i + 4);
    }
    const material = new THREE.MeshBasicMaterial({ color: STRIP.ready, side: THREE.DoubleSide, transparent: true });
    this.strips.set(strip.id, { material, phase: strip.from });
    const mesh = new THREE.Mesh(flat(pos, index), material);
    mesh.renderOrder = 3;
    this.group.add(mesh);
    // Мягкое голубое поле под шевронами.
    const glow: RibbonPoint[] = [];
    for (let s = strip.from - 1; s <= strip.to + 1; s += 1.5) {
      const p = path.at(s);
      glow.push({ ...path.offsetPoint(s, strip.offset), tx: p.tx, ty: p.ty });
    }
    const halo = new THREE.Mesh(
      ribbon(glow, strip.width + 1, 0.052),
      new THREE.MeshBasicMaterial({ color: 0x1b8fb0, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }),
    );
    halo.renderOrder = 2;
    this.group.add(halo);
  }

  /** Жёлтая рамка со штриховкой на бетоне. */
  private bay(x: number, y: number, angle: number, length: number, width: number): void {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const at = (u: number, v: number): Vec2 => ({ x: x + u * c - v * s, y: y + u * s + v * c });
    const box = (u0: number, v0: number, u1: number, v1: number) =>
      this.paint.quad([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], 0.03, 0xf0b21f);
    const X = length / 2;
    const Y = width / 2;
    const t = 0.18;
    box(-X, -Y, X, -Y + t);
    box(-X, Y - t, X, Y);
    box(-X, -Y, -X + t, Y);
    box(X - t, -Y, X, Y);
    for (let u = -X + 1; u + Y * 0.8 < X; u += 1.5) {
      this.paint.quad([at(u, -Y + 0.5), at(u + 0.35, -Y + 0.5), at(u + 0.35 + Y * 0.8, Y - 0.5), at(u + Y * 0.8, Y - 0.5)], 0.03, 0xf0b21f);
    }
  }

  private place(p: PropDef): void {
    const { kit } = this;
    const at = placed(p.x, p.y, p.angle);
    switch (p.kind) {
      case "container":
        return this.add(kit.container(p.color, 0, 1), at);
      case "yard":
        this.bay(p.x, p.y, p.angle, p.cols * 12.7 + 1.6, p.rows * 2.79 + 1.6);
        return this.add(kit.yard(p.cols, p.rows, p.levels, p.seed), at, p.levels > 1);
      case "warehouse":
        return this.add(kit.warehouse(p.length, p.width, p.height, p.color, p.number), at, true);
      case "crane":
        return this.add(kit.gantryCrane(p.span), at, true);
      case "quay-crane":
        return this.add(kit.quayCrane(13, p.reach), placed(p.x, p.y, p.angle + Math.PI), true);
      case "ship":
        return this.add(kit.ship(p.length, p.beam, p.color, p.seed), placed(p.x, p.y, p.angle, WATER_LEVEL), true);
      case "mast":
        return this.add(kit.mast(), at, true);
      case "crates":
        return this.add(kit.crates(p.seed), at);
      case "truck":
        return this.add(kit.truck(p.cab, p.load), at, true);
      case "forklift":
        return this.add(kit.forklift(), at);
      case "bay":
        return this.bay(p.x, p.y, p.angle, p.length, p.width);
      case "mole":
        return this.mole(p.x, p.y, p.angle, p.length);
    }
  }

  /** Волнорез: насыпь из тетраподов, маяк на дальнем конце. */
  private mole(x: number, y: number, angle: number, length: number): void {
    const { kit } = this;
    const { concrete } = PORT_COLORS;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const at = (u: number, v: number): Vec2 => ({ x: x + u * c - v * s, y: y + u * s + v * c });
    const deck = kit.model().box(length, 2.4, 5, concrete, [0, 0, 0], 0.2);
    this.add(deck, placed(x, y, angle, WATER_LEVEL + 0.9));
    const rock = kit.tetrapod();
    let i = 0;
    for (let u = -length / 2; u <= length / 2 + 3; u += 1.9) {
      for (const v of [-4.6, -3.2, 3.2, 4.6]) {
        const p = at(u + (i % 3) * 0.5, v + (i % 2) * 0.4);
        const m = placed(p.x, p.y, i * 1.7, WATER_LEVEL + (Math.abs(v) > 4 ? 0.25 : 0.95), 0.95 + (i % 4) * 0.08);
        this.add(rock, m);
        i++;
      }
    }
    const end = at(length / 2 - 3, 0);
    this.add(kit.lighthouse(), placed(end.x, end.y, 0, WATER_LEVEL + 2), true);
  }
}
