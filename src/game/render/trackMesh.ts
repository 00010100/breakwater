import * as THREE from "three";
import type { ChargeStripDef, PropDef } from "../content/types";
import type { Vec2 } from "../sim/spline";
import { pathOf, type Track, type Wall } from "../sim/track";
import { area, flat, ribbon, type RibbonPoint } from "./geometry";

const COLORS = {
  water: 0x1f8f95,
  ground: 0x8b8f94,
  road: 0x4a4e55,
  paint: 0xe9ecef,
  barrierA: 0xd9dde1,
  barrierB: 0x5d636b,
  noseA: 0xf2c230,
  strip: 0x27d3f5,
  stripUsed: 0x2f6f7c,
  containers: [0x9a6a5c, 0x5f7f8c, 0x7c8288, 0x8a8f7a],
  warehouse: 0x757b82,
  crane: 0xd8ae2c,
};

const BARRIER_HEIGHT = 0.9;
const BARRIER_THICKNESS = 0.5;

const paint = (color: number) =>
  new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
const solid = (color: number) => new THREE.MeshLambertMaterial({ color });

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

/** Серая трасса: дорога, борта, разметка, полосы подзарядки и ориентиры. */
export class TrackMesh {
  readonly group = new THREE.Group();
  private readonly strips = new Map<string, THREE.MeshBasicMaterial>();

  constructor(track: Track) {
    this.buildGround(track);
    this.buildRoad(track);
    this.buildBarriers(track);
    this.buildMarkings(track);
    for (const strip of track.strips) this.buildStrip(track, strip);
    this.buildProps(track.def.props);
  }

  /** Пройденные на этом круге полосы гаснут. */
  setUsedStrips(used: readonly string[]): void {
    for (const [id, material] of this.strips) {
      material.color.setHex(used.includes(id) ? COLORS.stripUsed : COLORS.strip);
    }
  }

  private buildGround(track: Track): void {
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(1600, 1600).rotateX(-Math.PI / 2),
      solid(COLORS.water),
    );
    water.position.y = -2;
    this.group.add(water);

    const { from, to, margin } = track.def.shore;
    const shore: Vec2[] = [];
    for (let s = from; s <= to; s += 6) {
      shore.push(track.main.offsetPoint(s, track.main.at(s).halfWidth + margin));
    }
    const first = shore[0];
    const last = shore[shore.length - 1];
    const land = [
      { x: first.x - 60, y: first.y + 500 },
      ...shore,
      { x: last.x + 500, y: last.y - 40 },
      { x: last.x + 500, y: first.y + 500 },
    ];
    this.group.add(new THREE.Mesh(area(land, [], 0), solid(COLORS.ground)));

    // Стенка причала, видна сбоку.
    const quay = new THREE.BufferGeometry();
    const pos: number[] = [];
    const edge = land.slice(0, shore.length + 2);
    for (let i = 0; i < edge.length - 1; i++) {
      const a = edge[i];
      const b = edge[i + 1];
      pos.push(a.x, 0, -a.y, a.x, -2, -a.y, b.x, 0, -b.y);
      pos.push(b.x, 0, -b.y, a.x, -2, -a.y, b.x, -2, -b.y);
    }
    quay.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    this.group.add(new THREE.Mesh(quay, paint(0x5c6167)));
  }

  private buildRoad(track: Track): void {
    const [left, right, ...islands] = track.walls;
    const geometry = area(
      right.points,
      [left.points, ...islands.map((w) => w.points)],
      0.02,
    );
    this.group.add(new THREE.Mesh(geometry, solid(COLORS.road)));
  }

  private buildBarriers(track: Track): void {
    const count = track.walls.reduce((n, w) => n + w.points.length, 0);
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, BARRIER_HEIGHT, BARRIER_THICKNESS),
      solid(0xffffff),
      count,
    );
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const at = new THREE.Vector3();
    const size = new THREE.Vector3(1, 1, 1);
    const color = new THREE.Color();
    let i = 0;
    for (const wall of track.walls) {
      const n = wall.points.length;
      wall.points.forEach((a, k) => {
        const b = wall.points[(k + 1) % n];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const tx = (b.x - a.x) / len;
        const ty = (b.y - a.y) / len;
        // Лицевая сторона борта совпадает со стеной физики, сам борт за ней.
        const back = BARRIER_THICKNESS / 2;
        at.set((a.x + b.x) / 2 - ty * back, BARRIER_HEIGHT / 2, -((a.y + b.y) / 2 + tx * back));
        q.setFromAxisAngle(up, Math.atan2(ty, tx));
        size.x = len + 0.05;
        mesh.setMatrixAt(i, m.compose(at, q, size));
        // Острова жёлто-серые: их нос важно заметить заранее.
        const light = wall.id.startsWith("island") ? COLORS.noseA : COLORS.barrierA;
        mesh.setColorAt(i, color.setHex(Math.floor(k / 2) % 2 ? COLORS.barrierB : light));
        i++;
      });
    }
    this.group.add(mesh);
  }

  private buildMarkings(track: Track): void {
    const white = paint(COLORS.paint);
    for (const wall of track.walls) {
      this.group.add(new THREE.Mesh(ribbon(alongWall(wall, 0.8), 0.2, 0.04, true), white));
    }

    // Прерывистая осевая: по главному пути, кроме узкой короткой ветки.
    const { main } = track;
    const pos: number[] = [];
    const index: number[] = [];
    const quad = (s: number, len: number, offset: number, width: number) => {
      const a = main.offsetPoint(s, offset - width / 2);
      const b = main.offsetPoint(s, offset + width / 2);
      const c = main.offsetPoint(s + len, offset - width / 2);
      const d = main.offsetPoint(s + len, offset + width / 2);
      const i = pos.length / 3;
      for (const p of [a, b, c, d]) pos.push(p.x, 0.04, -p.y);
      index.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
    };
    for (let s = 10; s < main.length - 6; s += 9) {
      if (track.branches.some((b) => s > b.from - 4 && s < b.to)) continue;
      quad(s, 3, 0, 0.18);
    }
    // Клетчатая линия финиша.
    const half = main.at(0).halfWidth;
    for (let row = 0; row < 3; row++) {
      for (let k = row % 2; k < half * 2; k += 2) quad(row - 1.5, 1, -half + k + 0.5, 1);
    }
    this.group.add(new THREE.Mesh(flat(pos, index), white));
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
        pos.push(p.x, 0.05, -p.y);
      };
      add(0, -half);
      add(depth, 0);
      add(0, half);
      add(thick, -half);
      add(depth + thick, 0);
      add(thick, half);
      index.push(i, i + 1, i + 3, i + 1, i + 4, i + 3, i + 1, i + 2, i + 4, i + 2, i + 5, i + 4);
    }
    const material = paint(COLORS.strip);
    this.strips.set(strip.id, material);
    this.group.add(new THREE.Mesh(flat(pos, index), material));
  }

  private buildProps(props: readonly PropDef[]): void {
    const box = (w: number, h: number, d: number, color: number, y = h / 2) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), solid(color));
      mesh.position.y = y;
      return mesh;
    };
    props.forEach((p, i) => {
      const g = new THREE.Group();
      g.position.set(p.x, 0, -p.y);
      g.rotation.y = p.angle;
      if (p.kind === "container") {
        g.add(box(12, 2.6, 2.4, COLORS.containers[i % COLORS.containers.length]));
      } else if (p.kind === "warehouse") {
        g.add(box(26, 6, 14, COLORS.warehouse));
        g.add(box(26.6, 0.5, 14.6, 0x5c6167, 6.2));
      } else {
        for (const x of [-7, 7]) {
          for (const z of [-4, 4]) {
            const leg = box(0.9, 9, 0.9, COLORS.crane);
            leg.position.set(x, 4.5, z);
            g.add(leg);
          }
          const beam = box(0.9, 0.9, 9, COLORS.crane, 9);
          beam.position.x = x;
          g.add(beam);
        }
        g.add(box(26, 1.1, 1.6, COLORS.crane, 9.6));
        g.add(box(3, 2, 2.6, 0x4a4e55, 8.4));
      }
      this.group.add(g);
    });
  }
}
