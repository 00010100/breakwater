import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { CARS, SHERSHEN } from "../src/game/content/cars";
import { buildCar } from "../src/game/render/carModel";
import { buildLivery } from "../src/game/render/livery";
import { PortMaterials } from "../src/game/render/materials";
import { CameraRig } from "../src/game/render/camera";
import { cameraSubject } from "../src/game/render/subject";
import type { World } from "../src/game/render/world";
import { buildWorld } from "../src/game/render/worlds";
import type { Path } from "../src/game/sim/spline";
import { segment } from "../src/game/render/textures";
import { TRACK_KITS } from "./helpers";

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
  /** Высота дороги и куда она идёт. */
  z: number;
  tx: number;
  ty: number;
}

/** Точки середины дороги по клеткам: быстро ответить, попадает ли точка на полотно. */
class Road {
  private readonly cells = new Map<string, RoadPoint[]>();

  constructor(paths: readonly Path[]) {
    for (const path of paths) {
      for (let s = 0; s <= path.length; s += 0.5) {
        const p = path.at(s);
        const point = { x: p.x, y: p.y, half: p.halfWidth, z: path.ground(s).z, tx: p.tx, ty: p.ty };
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

  /** На сколько метров точка на высоте h зашла на дорогу. Ноль — стоит вне её, под мостом или высоко над машинами. */
  depth(x: number, y: number, h: number): number {
    const near = this.cells.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? [];
    let best = 0;
    for (const p of near) {
      // Смотрим поперёк дороги: за краем трамплина она уже на другой высоте.
      if (h < p.z + LOW || h > p.z + HIGH || Math.abs((p.x - x) * p.tx + (p.y - y) * p.ty) > 0.5) continue;
      best = Math.max(best, p.half - Math.hypot(p.x - x, p.y - y));
    }
    return best;
  }
}

const kits = TRACK_KITS.map((k) => [k.name, k] as const);

describe.each(kits)("окружение: %s", (_, { track, routes }) => {
  let world: World;
  beforeAll(async () => {
    world = await buildWorld(track, routes, new PortMaterials());
  });
  const solid = () => world.group.children.filter((m): m is THREE.Mesh => m instanceof THREE.Mesh && m.castShadow);

  it("на дороге нет ничего выше бордюра", () => {
    const road = new Road([track.main, ...track.branches.map((b) => b.path)]);
    const found = new Set<string>();
    // Обрыв трамплина сам стоит поперёк дороги.
    const onLedge = (x: number, y: number) => track.ledges.some(({ a: p, b: q }) => segment(x, y, p.x, p.y, q.x, q.y) < 1);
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
        const steps = Math.max(1, Math.ceil(a.distanceTo(b)));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const h = a.y + (b.y - a.y) * t;
          const x = a.x + (b.x - a.x) * t;
          const y = -(a.z + (b.z - a.z) * t);
          if (road.depth(x, y, h) > EDGE && !onLedge(x, y)) found.add(`${Math.round(x / 4) * 4}, ${Math.round(y / 4) * 4}, ${Math.round(h)}`);
        }
      }
    }
    expect([...found]).toEqual([]);
  });

  it("в видах сверху ящики ничем не закрыты", () => {
    const blocks = solid();
    for (const m of blocks) m.geometry.computeBoundingSphere();
    const ray = new THREE.Raycaster();
    const { x, y } = track.main.at(0);
    const parked = {
      car: { x, y, z: 0, vz: 0, air: 0, heading: 0, vx: 0, vy: 0, yawRate: 0, steer: 0, throttle: 0, touchingWall: false, scrape: 0 },
      location: { path: "main", s: 0, offset: 0, progress: 0 },
      def: SHERSHEN,
    };
    for (const mode of ["iso", "calm", "far", "top"] as const) {
      const rig = new CameraRig(mode);
      rig.setAspect(16 / 9);
      rig.snap(cameraSubject(track, parked));
      const back = rig.camera.getWorldDirection(new THREE.Vector3()).negate();
      for (const row of track.rows) {
        for (const spot of row.spots) {
          ray.set(new THREE.Vector3(spot.x, spot.z + 1, -spot.y), back);
          expect(ray.intersectObjects(blocks, false), `${mode}, ряд ${row.id}`).toEqual([]);
        }
      }
    }
  });

  it("всё укладывается в бюджет треугольников и отрисовок", () => {
    const meshes = world.group.children.filter((m): m is THREE.Mesh => m instanceof THREE.Mesh);
    const triangles = meshes.reduce((sum, { geometry: g }) => sum + (g.index?.count ?? g.attributes.position.count) / 3, 0);
    expect(triangles).toBeLessThan(120_000);
    // Клетки карты: камера видит лишь несколько из них.
    expect(meshes.length).toBeLessThan(110);
  });

  it("собирается одинаково при каждом запуске", async () => {
    const again = await buildWorld(track, routes, new PortMaterials());
    const shape = (w: World) => w.group.children.map((m) => (m as THREE.Mesh).geometry.attributes.position.count);
    expect(shape(again)).toEqual(shape(world));
  });

  it("после смены трассы ничего не остаётся: геометрия и свои материалы освобождены", async () => {
    const gone = await buildWorld(track, routes, new PortMaterials());
    const parts = new Set<THREE.EventDispatcher<{ dispose: object }>>();
    gone.group.traverse((o) => {
      if (o instanceof THREE.Mesh) parts.add(o.geometry);
    });
    const total = parts.size;
    for (const p of parts) p.addEventListener("dispose", () => parts.delete(p));
    const scene = new THREE.Scene();
    scene.add(gone.group);
    gone.dispose();
    expect(total).toBeGreaterThan(20);
    expect(parts.size).toBe(0);
    expect(scene.children).toEqual([]);
  });
});

describe.each(CARS.map((c) => [c.name, c.id] as const))("машина «%s»", (_, id) => {
  const count = (g: THREE.BufferGeometry) => (g.index?.count ?? g.attributes.position.count) / 3;

  it("для заезда лёгкая, для гаража подробная, оба оружия на месте", () => {
    const livery = buildLivery(256, false, { car: id, design: "factory", color: 0xffffff });
    const race = buildCar(livery, "race", id);
    const garage = buildCar(livery, "garage", id);
    const body = (m: typeof race) => count(m.body.build()) + 4 * count(m.wheel.build());
    expect(body(race)).toBeLessThan(6_500);
    expect(body(garage)).toBeLessThan(30_000);
    expect(body(garage)).toBeGreaterThan(body(race));
    for (const part of [...Object.values(race.fronts), ...Object.values(race.traps)]) expect(count(part.build())).toBeGreaterThan(50);
  });
});
