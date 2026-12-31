import type { Route } from "../ai/route";
import type { PropDef } from "../content/types";
import type { Vec2 } from "../sim/spline";
import type { Track } from "../sim/track";
import { area, type RibbonPoint } from "./geometry";
import type { PortMaterials } from "./materials";
import { PORT_COLORS } from "./portKit";
import { placed, type V3 } from "./shapes";
import { alongWall, everyMetres, PAINT, sharpTurns, TILE, withWorldUv, World } from "./world";

const WATER_LEVEL = -2.2;
const CURB = { height: 0.72, width: 0.62 };

/** Порт вокруг трассы: двор, вода, дорога, борта, разметка и постройки. */
export class PortWorld extends World {
  private readonly shoreLine: Vec2[];
  /** Сколько блоков корпуса уже стоит: это их номера. */
  private blocks = 0;

  constructor(track: Track, routes: readonly Route[], materials: PortMaterials) {
    super(materials);
    this.shoreLine = this.buildGround(track);
    this.buildRoad(track, routes);
    this.buildInnerCurbs(track);
    this.buildOuterBarriers(track);
    // Щиты выше барьера: со стороны причала их видно раньше самого поворота.
    const board = this.kit.chevron();
    for (const t of sharpTurns(track, 1 / 34, 12)) if (t.board) this.board(track.main, t.s, t.side, 1.2, board, 0.45, 1.15);
    this.buildQuay();
    this.buildEdgeLines(track);
    this.buildMarkings(track);
    for (const p of track.def.props) this.place(p);
    this.flush();
    for (const strip of track.strips) this.buildStrip(track, strip);
  }

  private buildGround(track: Track): Vec2[] {
    // Доки сухие: дырка нужна и в земле, и в воде.
    const basins = track.def.props.filter((p) => p.kind === "basin").map(basinOutline);
    const sea = ([[-800, -800], [800, -800], [800, 800], [-800, 800]] as const).map(([x, y]) => ({ x, y }));
    this.mesh(area(sea, basins, WATER_LEVEL), this.materials.water);

    if (!track.def.shore) throw new Error(`у порта «${track.def.name}» не задан берег`);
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
    this.mesh(withWorldUv(area(land, basins, 0), TILE.ground), this.materials.ground);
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
    for (const p of everyMetres(pts, 7, false)) {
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

  /** Белая линия и жёлтые метки вдоль бортов. */
  private buildEdgeLines(track: Track): void {
    const { paint } = this;
    const { white, yellow } = PAINT;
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
  }

  private place(p: PropDef): void {
    const { kit } = this;
    const at = placed(p.x, p.y, p.angle);
    switch (p.kind) {
      case "container":
        return this.add(kit.container(p.color, 0, 1), at);
      case "yard":
        this.bay(p.x, p.y, p.angle, p.cols * 12.7 + 1.6, p.rows * 2.79 + 1.6);
        return this.add(kit.yard(p.cols, p.rows, p.levels, p.seed, p.hue), at, p.levels > 1);
      case "warehouse":
        return this.add(kit.warehouse(p.length, p.width, p.height, p.color, p.number), at, true);
      case "crane":
        return this.add(kit.gantryCrane(p.span, p.number), at, true);
      case "quay-crane":
        return this.add(kit.quayCrane(p.reach, p.number), placed(p.x, p.y, p.angle + Math.PI), true);
      case "ship":
        return this.add(kit.ship(p.length, p.beam, p.color, p.seed), placed(p.x, p.y, p.angle, WATER_LEVEL), true);
      case "mast":
        return this.add(kit.mast(), at, true);
      case "stuff":
        return this.add(kit.stuff(p.seed), at);
      case "truck":
        return this.add(kit.truck(p.cab, p.load), at, true);
      case "forklift":
        return this.add(kit.forklift(), at);
      case "bay":
        return this.bay(p.x, p.y, p.angle, p.length, p.width);
      case "basin":
        return this.add(kit.basin(p.length, p.width, p.depth, p.ship), at);
      case "mole":
        return this.mole(p.x, p.y, p.angle, p.length);
      case "lighthouse":
        this.flashes.push({ kind: "lamp", x: p.x, y: p.y, h: 12 });
        return this.add(kit.lighthouse(), placed(p.x, p.y, p.angle, -0.2), true);
      case "hull": {
        this.blocks += 1;
        // Варят на палубе у обоих бортов и на торце.
        const c = Math.cos(p.angle);
        const s = Math.sin(p.angle);
        for (const [u, v] of [[0.3, 0.46], [-0.34, -0.46], [0.5, -0.1]]) {
          const [along, across] = [u * p.length, v * p.beam];
          this.flashes.push({ kind: "weld", x: p.x + along * c - across * s, y: p.y + along * s + across * c, h: p.height + 1.4 });
        }
        return this.add(kit.hullBlock(p.length, p.beam, p.height, p.color, this.blocks), at, true);
      }
      case "weld":
        this.flashes.push({ kind: "weld", x: p.x, y: p.y, h: p.h });
        return;
    }
  }

  /** Волнорез: насыпь из тетраподов. */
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
  }
}

/** Углы дока на карте: в этом месте в земле дыра. */
function basinOutline(p: PropDef): Vec2[] {
  if (p.kind !== "basin") return [];
  const c = Math.cos(p.angle);
  const s = Math.sin(p.angle);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => {
    const u = (i * p.length) / 2;
    const v = (j * p.width) / 2;
    return { x: p.x + u * c - v * s, y: p.y + u * s + v * c };
  });
}
