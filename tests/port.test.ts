import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { buildRoutes } from "../src/game/ai/route";
import { PortMaterials } from "../src/game/render/materials";
import { PortWorld } from "../src/game/render/portWorld";
import type { Path } from "../src/game/sim/spline";
import { track } from "./helpers";

/** Высота, на которой предмет над дорогой заденет машину или закроет её. */
const LOW = 0.6;
const HIGH = 5.5;
/** Бордюр и барьер стоят на самом краю, внутрь дороги им можно зайти не дальше. */
const EDGE = 0.35;
const CELL = 8;

interface RoadPoint {
  x: number;
  y: number;
  half: number;
}

/** Точки середины дороги по клеткам: быстро ответить, попадает ли точка на полотно. */
class Road {
  private readonly cells = new Map<string, RoadPoint[]>();

  constructor(paths: readonly Path[]) {
    for (const path of paths) {
      for (let s = 0; s <= path.length; s += 0.5) {
        const p = path.at(s);
        const point = { x: p.x, y: p.y, half: p.halfWidth };
        const reach = Math.ceil((p.halfWidth + 1) / CELL);
        const cx = Math.floor(p.x / CELL);
        const cy = Math.floor(p.y / CELL);
        for (let i = -reach; i <= reach; i++) {
          for (let j = -reach; j <= reach; j++) {
            const key = `${cx + i},${cy + j}`;
            const list = this.cells.get(key);
            if (list) list.push(point);
            else this.cells.set(key, [point]);
          }
        }
      }
    }
  }

  /** На сколько метров точка зашла на дорогу. Ноль — стоит вне её. */
  depth(x: number, y: number): number {
    const near = this.cells.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? [];
    let best = 0;
    for (const p of near) best = Math.max(best, p.half - Math.hypot(p.x - x, p.y - y));
    return best;
  }
}

describe("порт вокруг трассы", () => {
  let world: PortWorld;
  beforeAll(() => {
    world = new PortWorld(track, buildRoutes(track), new PortMaterials());
  });
  const solid = () => world.group.children.filter((m): m is THREE.Mesh => m instanceof THREE.Mesh && m.castShadow);

  it("на дороге нет ничего выше бордюра", () => {
    const road = new Road([track.main, ...track.branches.map((b) => b.path)]);
    const found = new Set<string>();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    for (const { geometry } of solid()) {
      const { position } = geometry.attributes;
      const index = geometry.index;
      const count = index ? index.count : position.count;
      const vertex = (i: number) => (index ? index.getX(i) : i);
      for (let i = 0; i < count; i++) {
        a.fromBufferAttribute(position, vertex(i));
        b.fromBufferAttribute(position, vertex(i % 3 === 2 ? i - 2 : i + 1));
        if (Math.max(a.y, b.y) < LOW || Math.min(a.y, b.y) > HIGH) continue;
        const steps = Math.max(1, Math.ceil(a.distanceTo(b)));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const h = a.y + (b.y - a.y) * t;
          const x = a.x + (b.x - a.x) * t;
          const y = -(a.z + (b.z - a.z) * t);
          if (h > LOW && h < HIGH && road.depth(x, y) > EDGE) found.add(`${Math.round(x / 4) * 4}, ${Math.round(y / 4) * 4}`);
        }
      }
    }
    expect([...found]).toEqual([]);
  });
});
