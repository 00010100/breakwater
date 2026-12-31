import * as THREE from "three";
import type { Route } from "../ai/route";
import type { ChargeStripDef } from "../content/types";
import type { Vec3 } from "../sim/relief";
import type { Path, Vec2 } from "../sim/spline";
import { pathOf, type Track, type Wall } from "../sim/track";
import { flat, ribbon, type RibbonPoint } from "./geometry";
import type { PortMaterials } from "./materials";
import { PortKit } from "./portKit";
import { type Particles, SPRITE } from "./particles";
import { type Model, placed } from "./shapes";

// Общее для окружения всех трасс: клетки карты, разметка, следы шин, полосы.

/** Клетка, по которой неподвижные предметы сливаются в один вызов отрисовки, метры. */
export const CELL = 56;
/** Через сколько метров повторяются плитки двора и асфальта. */
export const TILE = { ground: 12, road: 10 };

const STRIP = { ready: 0x27d3f5, used: 0x2f6f7c };

/** Батарейка на полосе заряда: длина по ходу, ширина и толщина рамки, метры. */
const BATTERY = { length: 4.2, width: 2.3, frame: 0.26 };

/** Рамка, носик и три деления: от и до по ходу, левый и правый край. */
function batteryParts(): [number, number, number, number][] {
  const { length, width, frame: f } = BATTERY;
  const w = width / 2;
  const bar = (length - f * 5) / 3;
  return [
    [0, f, -w, w],
    [length - f, length, -w, w],
    [f, length - f, -w, f - w],
    [f, length - f, w - f, w],
    [length, length + 0.45, -w * 0.4, w * 0.4],
    ...[0, 1, 2].map((i): [number, number, number, number] => [f * 2 + i * (bar + f), f * 2 + i * (bar + f) + bar - f * 0.5, f * 2 - w, w - f * 2]),
  ];
}

export const PAINT = { white: 0xe9e6df, yellow: 0xf0b21f, dark: 0x24262a };

interface Cell {
  low: Model | null;
  tall: Model | null;
}

/** Копит разметку на земле: четырёхугольники с цветом. h — на сколько краска выше дороги под своей точкой. */
export class Paint {
  private readonly pos: number[] = [];
  private readonly uv: number[] = [];
  private readonly color: number[] = [];
  private readonly index: number[] = [];
  private readonly shade = new THREE.Color();

  quad(points: readonly Vec3[], h: number, tint: number): void {
    const at = this.pos.length / 3;
    this.shade.setHex(tint);
    // Лицом вверх, в каком бы порядке ни дали точки.
    const [a, b, c, d] = points;
    const up = (c.x - a.x) * (d.y - b.y) - (c.y - a.y) * (d.x - b.x) > 0;
    for (const p of up ? points : [...points].reverse()) {
      this.pos.push(p.x, (p.z ?? 0) + h, -p.y);
      this.uv.push(p.x / 5, p.y / 5);
      this.color.push(this.shade.r, this.shade.g, this.shade.b);
    }
    this.index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }

  /** Полоса вдоль пути: s — начало, offset — сдвиг середины вправо. */
  along(path: Path, s: number, length: number, offset: number, width: number, h: number, tint: number): void {
    this.quad(
      [
        path.spot(s, offset - width / 2),
        path.spot(s, offset + width / 2),
        path.spot(s + length, offset + width / 2),
        path.spot(s + length, offset - width / 2),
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

export const withWorldUv = (g: THREE.BufferGeometry, tile: number): THREE.BufferGeometry => {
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
export function alongWall(wall: Wall, inset: number): RibbonPoint[] {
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

/** Точки через равные промежутки вдоль линии. closed — последняя точка соединена с первой. */
export function* everyMetres(points: readonly RibbonPoint[], step: number, closed = true): Generator<RibbonPoint> {
  let left = step / 2;
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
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

/**
 * Метры крутых поворотов главного пути и внешняя сторона каждого. board — здесь
 * место щиту, они идут через every метров. У развилок щитов нет: там край одной
 * дороги лежит посреди другой.
 */
export function* sharpTurns({ main, branches }: Track, curvature: number, every: number): Generator<{ s: number; side: 1 | -1; board: boolean }> {
  let last = -99;
  for (let s = 0; s < main.length; s += 1) {
    const bend = main.at((s + 4) % main.length).curvature;
    if (Math.abs(bend) < curvature || branches.some((b) => s > b.from - 8 && s < b.to + 8)) continue;
    const board = s - last >= every;
    if (board) last = s;
    yield { s, side: bend > 0 ? -1 : 1, board };
  }
}

/** Место, где что-то вспыхивает: сварка или лампа маяка. h — высота. */
interface Flash extends Vec2 {
  kind: "weld" | "lamp";
  h: number;
}
/** Дальше этого от игрока вспышек не видно, метры. */
const FLASH_REACH = { weld: 70, lamp: 130 };
/** Как часто дуга меняет яркость, секунды. */
const FLICKER = 0.05;

/** Окружение одной трассы. Собирается один раз, при смене трассы освобождается целиком. */
export abstract class World {
  readonly group = new THREE.Group();
  readonly materials: PortMaterials;
  protected readonly kit: PortKit;
  protected readonly paint = new Paint();
  private readonly cells = new Map<string, Cell>();
  private readonly strips = new Map<string, { material: THREE.MeshBasicMaterial; phase: number }>();
  protected readonly flashes: Flash[] = [];
  private sinceFlicker = 0;
  /** Материалы только этой трассы: общие живут дальше. */
  protected readonly own: THREE.Material[] = [];
  /** Из чего дорога и всё, что на ней нарисовано. */
  protected surface: { road: THREE.Material; rubber: THREE.Material; paint: THREE.Material };

  constructor(materials: PortMaterials) {
    this.materials = materials;
    this.kit = new PortKit(materials.atlas);
    this.surface = materials;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) (o.geometry as THREE.BufferGeometry).dispose();
    });
    for (const m of this.own) m.dispose();
    this.group.clear();
    this.group.removeFromParent();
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

  /** Крыша над машиной игрока. Нужна только там, где есть тоннели. */
  cover(_at: { path: string; s: number }, _above: boolean, _frameSeconds: number): void {}

  /** Сварка вспыхивает сериями, маяк мигает раз в три секунды. eye — где игрок. */
  flicker(particles: Particles, eye: Vec2, frameSeconds: number): void {
    this.sinceFlicker += frameSeconds;
    if (this.sinceFlicker < FLICKER) return;
    this.sinceFlicker %= FLICKER;
    const time = this.materials.uniforms.time.value;
    this.flashes.forEach(({ kind, x, y, h }, i) => {
      if (Math.hypot(x - eye.x, y - eye.y) > FLASH_REACH[kind]) return;
      const light = { x, y, h, sprite: SPRITE.flash, glow: 1, extra: true, rise: 0.01 };
      if (kind === "lamp") {
        const beat = Math.sin((time * Math.PI * 2) / 3);
        if (beat > 0.55) particles.spawn({ ...light, life: 0.2, from: 5, to: 5, color: 0xffe2a0, alpha: 0.5 * beat });
        return;
      }
      if (Math.sin(time * 1.3 + i * 2.4) + 0.5 * Math.sin(time * 3.1 + i) < 0.25) return;
      const size = 1.4 + particles.random() * 1.8;
      particles.spawn({ ...light, life: 0.09, from: size, to: size * 0.7, color: 0xcfe8ff, fade: 0x6fb4ff, alpha: 0.95 });
      if (particles.random() > 0.5) return;
      const spark = () => (particles.random() - 0.5) * 5;
      particles.spawn({ ...light, sprite: SPRITE.dot, vx: spark(), vy: spark(), vh: 1.5 + particles.random() * 2, fall: 9, drag: 0.6, life: 0.5, from: 0.16, to: 0.05, color: 0xffd890, fade: 0xff7a1e, alpha: 1 });
    });
  }

  /** Щит со стрелками у внешнего края поворота, лицом к дороге. */
  protected board(path: Path, s: number, side: 1 | -1, beyond: number, board: Model, h = 0, scale = 1): void {
    const { tx, ty, halfWidth } = path.at(s);
    const p = path.spot(s, side * (halfWidth + beyond));
    this.add(side > 0 ? board : board.mirrored(), placed(p.x, p.y, Math.atan2(ty, tx) + (side > 0 ? Math.PI : 0), p.z + h, scale));
  }

  protected mesh(geometry: THREE.BufferGeometry, material: THREE.Material, casts = false): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = casts;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    return mesh;
  }

  /** Слить предмет с остальными в его клетке карты. */
  protected add(model: Model, matrix: THREE.Matrix4, tall = false): void {
    this.slot(matrix.elements[12], -matrix.elements[14], tall).merge(model, matrix);
  }

  /** Общий предмет клетки карты, в которой лежит точка x, y. */
  protected slot(x: number, y: number, tall = false): Model {
    const key = `${Math.floor(x / CELL)},${Math.floor(-y / CELL)}`;
    let cell = this.cells.get(key);
    if (!cell) this.cells.set(key, (cell = { low: null, tall: null }));
    return (cell[tall ? "tall" : "low"] ??= this.kit.model());
  }

  protected flush(): void {
    for (const cell of this.cells.values()) {
      if (cell.low) this.mesh(cell.low.build(), this.materials.low, true);
      if (cell.tall) this.mesh(cell.tall.build(), this.materials.tall, true);
    }
    this.cells.clear();
    this.mesh(this.paint.geometry(), this.surface.paint).renderOrder = 2;
  }

  /** Накатанные следы шин вдоль гоночных линий. */
  protected buildRubber(track: Track, routes: readonly Route[]): void {
    const pos: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    const strip = (line: readonly (Vec3 & { bank?: number })[], shift: number, width: number, phase: number) => {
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
          pos.push(p.x + nx * d, (p.z ?? 0) - (p.bank ?? 0) * d + 0.03, -(p.y + ny * d));
          uv.push(u, s / 14);
        }
        // Через обрыв трамплина следов нет.
        if (i > 0 && Math.abs((p.z ?? 0) - (line[i - 1].z ?? 0)) < 0.7) {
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
      const line: (Vec3 & { bank?: number })[] = [];
      // На подъёмах точки чаще: иначе след на гребне уходил бы под асфальт.
      for (let r = from; r <= to; r += track.relief ? 1 : 2) line.push({ ...route.point(r, route.ideal(r)), ...(track.relief ? route.ground(r, route.ideal(r)) : {}) });
      if (!branch) line.push(line[0]);
      for (const [shift, width] of [[-0.8, 0.5], [0.8, 0.5], [-2.1, 0.4], [1.9, 0.35], [0, 3.4]]) strip(line, shift, width, shift * 3);
    }
    const g = flat(pos, index);
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    this.mesh(g, this.surface.rubber).renderOrder = 1;
  }

  /** Осевая, стрелки, финиш и места на старте. */
  protected buildMarkings(track: Track): void {
    const { paint } = this;
    const { white } = PAINT;
    // Прерывистая осевая: по главному пути, кроме узкой короткой ветки.
    const { main } = track;
    for (let s = 14; s < main.length - 6; s += 9) {
      if (track.branches.some((b) => s > b.from - 4 && s < b.to)) continue;
      paint.along(main, s, 3, 0, 0.18, 0.045, white);
    }
    // Стрелки по ходу движения.
    for (const s of track.def.arrows) {
      for (const k of [0, 1.7]) {
        for (const side of [-1, 1]) {
          const o = -main.at(s).paved * 0.45;
          paint.quad(
            [
              main.spot(s + k, o + side * 1.1),
              main.spot(s + k + 0.7, o + side * 1.1),
              main.spot(s + k + 1.9, o),
              main.spot(s + k + 1.2, o),
            ],
            0.045,
            white,
          );
        }
      }
    }
    // Клетчатая линия финиша.
    const half = main.at(0).paved - 1.15;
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
  protected buildStrip(track: Track, strip: ChargeStripDef): void {
    const path = pathOf(track, strip.path);
    const pos: number[] = [];
    const index: number[] = [];
    const half = strip.width / 2;
    const depth = 1.5;
    const thick = 1.3;
    for (let s = strip.from, n = 0; s + depth + thick <= strip.to; s += 3.2, n++) {
      const add = (ds: number, off: number) => {
        const p = path.spot(s + ds, strip.offset + off);
        pos.push(p.x, p.z + 0.055, -p.y);
      };
      // Каждый пятый знак — батарейка: полоса даёт заряд, а не скорость.
      if (n % 5 === 2 && s + BATTERY.length + 1 <= strip.to) {
        for (const [from, to, left, right] of batteryParts()) {
          const i = pos.length / 3;
          for (const [ds, off] of [[from, left], [to, left], [to, right], [from, right]]) add(ds, off);
          index.push(i, i + 1, i + 2, i, i + 2, i + 3);
        }
        s += 3.2;
        continue;
      }
      const i = pos.length / 3;
      add(0, -half);
      add(depth, 0);
      add(0, half);
      add(thick, -half);
      add(depth + thick, 0);
      add(thick, half);
      index.push(i, i + 1, i + 3, i + 1, i + 4, i + 3, i + 1, i + 2, i + 4, i + 2, i + 5, i + 4);
    }
    const material = new THREE.MeshBasicMaterial({ color: STRIP.ready, side: THREE.DoubleSide, transparent: true });
    this.own.push(material);
    this.strips.set(strip.id, { material, phase: strip.from });
    const mesh = new THREE.Mesh(flat(pos, index), material);
    mesh.renderOrder = 3;
    this.group.add(mesh);
    // Мягкое голубое поле под шевронами.
    const glow: RibbonPoint[] = [];
    for (let s = strip.from - 1; s <= strip.to + 1; s += 1.5) {
      const p = path.at(s);
      glow.push({ ...path.spot(s, strip.offset), tx: p.tx, ty: p.ty });
    }
    const soft = new THREE.MeshBasicMaterial({ color: 0x1b8fb0, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
    this.own.push(soft);
    const halo = new THREE.Mesh(ribbon(glow, strip.width + 1, 0.052), soft);
    halo.renderOrder = 2;
    this.group.add(halo);
  }

  /** Жёлтая рамка со штриховкой на бетоне. */
  protected bay(x: number, y: number, angle: number, length: number, width: number): void {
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

}
