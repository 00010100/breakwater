import * as THREE from "three";
import { seeded } from "../ai/random";
import type { Route } from "../ai/route";
import type { Vec2 } from "../sim/spline";
import { groundAt, locate, pathOf, type Track } from "../sim/track";
import { area } from "./geometry";
import { lightMaterial, type PortMaterials } from "./materials";
import { lamp, startGate } from "./reliefKit";
import { type Edge, Glow, ReliefWorld } from "./reliefWorld";
import { placed, type V3 } from "./shapes";
import { fbm, hexRgb, Picture, smoothstep } from "./textures";
import { CELL, withWorldUv } from "./world";

/** Цвета ночи. Красного среди них нет: он только у угроз. */
const TEAL = 0x22e0cf;
const WARM = 0xffd9a0;
const BLUE = 0x4a8bff;
const VIOLET = 0x9a7bff;
const SIGNS = [TEAL, WARM, BLUE, VIOLET, 0xeaf6ff];

const STEEL = 0x323c50;
const WALL = 0x3d4860;

/** Окна домов: сколько метров на повтор рисунка, окон в нём по ширине и высоте. */
const FACADE = { metres: 24, columns: 8, rows: 8 };
/** Южнее этого берег и море. */
const SHORE = -112;
/** Тоннель: высота потолка и сколько места его стене нужно до открытой дороги, метры. */
const TUNNEL = { height: 6.3, gap: 4.2 };

/** Свет, который лежит на мокрой дороге: четырёхугольники с цветом в каждой вершине. */
class Shine {
  private readonly pos: number[] = [];
  private readonly color: number[] = [];

  /** powers — яркость в каждой вершине, доля полной. */
  quad(points: readonly V3[], tint: number, powers: readonly number[]): void {
    const [r, g, b] = hexRgb(tint);
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(...points[i]);
      this.color.push(r * powers[i], g * powers[i], b * powers[i]);
    }
  }

  /** Круглое пятно от фонаря. */
  pool(x: number, y: number, floor: (x: number, y: number) => number | null, radius: number, tint: number, power: number): void {
    const sides = 14;
    const middle = floor(x, y) ?? 0;
    const ring = (part: number, i: number): { at: V3; power: number } => {
      const a = (i * Math.PI * 2) / sides;
      const [px, py] = [x + Math.cos(a) * part * radius, y - Math.sin(a) * part * radius];
      const z = floor(px, py);
      // За краем моста и подъёма пятну лечь не на что.
      return { at: [px, (z ?? middle) + 0.045, -py], power: z === null ? 0 : power * (1 - part) ** 1.4 };
    };
    for (const [near, far] of [[0, 0.3], [0.3, 0.65], [0.65, 1]]) {
      for (let i = 0; i < sides; i++) {
        const corners = [ring(near, i), ring(near, i + 1), ring(far, i + 1), ring(far, i)];
        this.quad(corners.map((c) => c.at), tint, corners.map((c) => c.power));
      }
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.color, 3));
    return g;
  }
}

/** Стена дома с окнами: чёрным — тёмные, цветом — где горит свет. */
function windows(): THREE.DataTexture {
  const pic = new Picture(256);
  const random = seeded(19);
  const lit = Array.from({ length: FACADE.columns * FACADE.rows }, () => (random() < 0.34 ? 0.35 + random() * 0.65 : 0));
  const cold = lit.map(() => random() < 0.3);
  pic.paint(0, 0, 256, 256, (u, v) => {
    const [x, y] = [u * FACADE.columns, v * FACADE.rows];
    const k = Math.floor(y) * FACADE.columns + Math.floor(x);
    const [fx, fy] = [x % 1, y % 1];
    const inside = fx > 0.2 && fx < 0.8 && fy > 0.28 && fy < 0.78 ? 1 : 0;
    const p = inside * lit[k];
    return cold[k] ? [p * 0.55, p * 0.85, p] : [p, p * 0.78, p * 0.46];
  });
  return pic.texture({ repeat: true });
}

/** Лужи: где асфальт блестит сильнее. */
function puddles(): THREE.DataTexture {
  const pic = new Picture(256);
  pic.paint(0, 0, 256, 256, (u, v) => {
    const wet = smoothstep(0.48, 0.66, fbm(u * 6, v * 6, 4, 6, 211));
    return [wet, wet, wet];
  });
  return pic.texture({ repeat: true, linear: true });
}

/**
 * Ночной город после дождя. Отражения не считаются: свет вывесок и фонарей
 * лежит на асфальте готовыми полосами. Дома не выше, чем далеко от дороги,
 * поэтому машину не закрывают ни в одном виде.
 */
export class NeonWorld extends ReliefWorld {
  private readonly shine = new Shine();
  /** Свет на мосту и над тоннелем: исчезает вместе с ними, когда машина внизу. */
  private readonly high = new Glow();
  private readonly textures: THREE.Texture[] = [];
  /** Крытый участок ветки. */
  private readonly tunnel: { from: number; to: number };

  constructor(track: Track, routes: readonly Route[], materials: PortMaterials) {
    super(track, materials);
    this.tunnel = this.apart(track.branches[0], TUNNEL.gap);
    const wet = this.wetRoad();
    this.surface = { road: wet, rubber: materials.over(materials.rubber), paint: materials.over(materials.paint) };
    this.own.push(wet, this.surface.rubber, this.surface.paint);
    const verge = new THREE.MeshLambertMaterial({ map: materials.concrete, color: 0x56617a });
    const kerb = materials.over(verge);
    this.own.push(verge, kerb);

    this.buildGround(verge);
    this.buildRoad(routes, kerb, 0.5);
    this.buildBarriers();
    this.buildViaduct();
    this.buildTunnel();
    this.buildLamps();
    this.buildCity();
    this.buildMarkings(track);
    const { main } = track;
    const { tx, ty, halfWidth } = main.at(0);
    this.add(startGate(this.kit, halfWidth + 0.8, 6.4, WALL), placed(main.at(0).x, main.at(0).y, -Math.atan2(tx, ty)), true);
    for (const side of [-1, 1]) {
      const p = main.offsetPoint(0, side * (halfWidth + 0.8));
      this.high.box([p.x, 3.4, -p.y], [0.62, 5, 0.62], 0, TEAL, 0.9);
    }
    this.flush();
    for (const strip of track.strips) this.buildStrip(track, strip);

    const light = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const lifted = materials.over(light);
    this.own.push(light, lifted);
    this.group.add(new THREE.Mesh(this.glow.geometry(), light), new THREE.Mesh(this.high.geometry(), lifted));
    const base = lightMaterial();
    const over = materials.over(base);
    this.own.push(base, over);
    const shine = new THREE.Mesh(this.shine.geometry(), over);
    shine.renderOrder = 2;
    this.group.add(shine);
  }

  override dispose(): void {
    super.dispose();
    for (const t of this.textures) t.dispose();
  }

  /** Подъёмы стоят на стенах, земля вокруг ровная. */
  protected override wild(): number {
    return 0;
  }

  protected override soil(): void {}

  private wetRoad(): THREE.Material {
    const map = puddles();
    this.textures.push(map);
    const road = this.materials.road.clone();
    road.color.setHex(0x5b6785);
    road.onBeforeCompile = (shader) => {
      shader.uniforms.uWet = { value: map };
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D uWet;")
        .replace(
          "#include <map_fragment>",
          /* glsl */ `#include <map_fragment>
          {
            float wet = texture2D(uWet, vMapUv * 0.21).r;
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03, 0.075, 0.13), wet * 0.6);
          }`,
        );
    };
    road.customProgramCacheKey = () => "neon-road";
    const out = this.materials.over(road);
    road.dispose();
    return out;
  }

  private buildGround(material: THREE.Material): void {
    const [x0, x1, y1] = [-330, 420, 300];
    const land: Vec2[] = [{ x: x0, y: SHORE }, { x: x1, y: SHORE }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    this.mesh(withWorldUv(area(land, [], -0.07), 12), material);
    const sea: Vec2[] = [{ x: x0, y: -420 }, { x: x1, y: -420 }, { x: x1, y: SHORE }, { x: x0, y: SHORE }];
    const water = new THREE.MeshLambertMaterial({ color: 0x1b3a66 });
    this.own.push(water);
    this.mesh(area(sea, [], -2.4), water);
    for (let x = x0; x < x1; x += 12) {
      this.slot(x, SHORE).quad([x, -2.6, -SHORE], [x + 12, -2.6, -SHORE], [x + 12, 0.25, -SHORE], [x, 0.25, -SHORE], WALL);
      this.glow.box([x + 6, 0.3, -SHORE - 0.2], [11, 0.12, 0.12], 0, BLUE, 0.8);
      // Дорожка света на воде.
      if (x % 36 === 0) this.shine.quad([[x, -2.3, -SHORE + 1], [x + 5, -2.3, -SHORE + 1], [x + 7, -2.3, -SHORE + 60], [x - 2, -2.3, -SHORE + 60]], x % 72 === 0 ? WARM : TEAL, [0.3, 0.3, 0, 0]);
    }
  }

  /** Ограждение с полосой света и её отблеск на мокром асфальте. */
  private buildBarriers(): void {
    const section = [[0, -0.05], [0.02, 0.78], [-0.34, 0.78], [-0.36, -0.5]] as const;
    for (const wall of this.track.walls) {
      const tint = wall.id.startsWith("left") ? TEAL : wall.id.startsWith("right") ? BLUE : WARM;
      this.fence(wall, section, (k) => (k === 1 ? 0x48556f : STEEL));
      const line = this.edges(wall);
      const light = wall.level === 1 ? this.high : this.glow;
      const at = (p: Edge, inset: number, h: number): V3 => [p.x + p.ty * inset, p.z + h, -(p.y - p.tx * inset)];
      for (let i = 0; i < line.length - (wall.closed ? 0 : 1); i++) {
        const [a, b] = [line[i], line[(i + 1) % line.length]];
        light.quad([at(a, 0.035, 0.5), at(b, 0.035, 0.5), at(b, 0.035, 0.66), at(a, 0.035, 0.66)], tint);
        light.quad([at(a, 0, 0.8), at(b, 0, 0.8), at(b, -0.12, 0.8), at(a, -0.12, 0.8)], tint, 0.8);
        this.shine.quad([at(a, 0.1, 0.034), at(b, 0.1, 0.034), at(b, 3.1, 0.034), at(a, 3.1, 0.034)], tint, [0.27, 0.27, 0, 0]);
      }
    }
  }

  /** Подъём и спуск на глухих стенах с арками света, посередине мост на опорах. */
  private buildViaduct(): void {
    const { main, decks, walls } = this.track;
    for (const wall of walls) {
      if (wall.level === 1) continue;
      const line = this.edges(wall);
      line.forEach((a, i) => {
        const b = line[i + 1];
        if (!b || Math.max(a.z, b.z) < 0.35) return;
        const at = (p: Edge, inset: number, z: number): V3 => [p.x + p.ty * inset, z, -(p.y - p.tx * inset)];
        this.slot(a.x, a.y).quad(at(b, -0.5, -0.1), at(a, -0.5, -0.1), at(a, -0.5, a.z - 0.1), at(b, -0.5, b.z - 0.1), i % 2 ? WALL : 0x46526c);
        if (i % 4 === 0 && a.z > 3) this.glow.quad([at(b, -0.54, 0.5), at(a, -0.54, 0.5), at(a, -0.54, a.z - 1.6), at(b, -0.54, a.z - 1.6)], i % 8 ? WARM : TEAL, 0.5);
      });
    }
    for (const deck of decks) {
      const half = (s: number): number => main.at(s).halfWidth + 0.5;
      const slab = this.kit.model();
      this.along(slab, main, deck.from, deck.to, 2, (s) => [[-half(s), -0.08], [half(s), -0.08], [half(s), -0.95], [-half(s), -0.95]], (k) => (k === 0 ? STEEL : WALL));
      const mid = main.at((deck.from + deck.to) / 2);
      this.slot(mid.x, mid.y, true).merge(slab);
      // Опоры стоят по обе стороны нижней дороги, а не на ней.
      const lower = (p: Vec2): boolean => {
        const on = main.project(p.x, p.y, 0);
        return on.distance > main.at(on.s).halfWidth + 1.6 || Math.abs(main.ground(on.s).z) > 2;
      };
      const spots = (s: number): Vec2[] => [-1, 1].map((side) => main.offsetPoint(s, side * (half(s) - 1.6)));
      for (let s = deck.from + 1; s < deck.to; s += 1) {
        const start = s;
        while (s < deck.to && spots(s).every(lower)) s += 1;
        const n = Math.max(1, Math.round((s - 1 - start) / 16));
        if (s > start) {
          for (let i = 0; i <= n; i++) {
            for (const p of spots(start + ((s - 1 - start) * i) / n)) {
              this.add(this.kit.model().box(1.3, deck.z - 0.9, 1.3, WALL, [0, (deck.z - 0.9) / 2, 0], 0.12), placed(p.x, p.y, -Math.atan2(mid.tx, mid.ty)), true);
            }
          }
        }
      }
      // Свет снизу моста на нижнюю дорогу.
      for (const s of [deck.from + 12, deck.to - 12]) {
        const p = main.at(s);
        this.high.box([p.x, deck.z - 1.02, -p.y], [6, 0.08, 0.3], -Math.atan2(p.tx, p.ty), WARM);
      }
    }
  }

  private buildTunnel(): void {
    const branch = this.track.branches[0];
    if (!branch) return;
    const { path } = branch;
    const { from, to } = this.tunnel;
    const { height } = TUNNEL;
    const wide = (s: number): number => path.at(s).halfWidth + 0.45;
    const top = this.kit.model();
    this.along(top, path, from, to, 3, (s) => [[-wide(s) - 2.6, height + 1], [wide(s) + 2.6, height + 1], [wide(s) + 2.6, height], [-wide(s) - 2.6, height]], (k) => (k === 0 ? 0x39445c : WALL));
    // Порталы с рамкой света и вентиляция на крыше.
    for (let s = from + 14; s < to - 8; s += 22) {
      const p = path.at(s);
      top.merge(this.kit.model().box(3.4, 1.1, 2.2, 0x56627c, [0, height + 1.5, 0], 0.1), placed(p.x, p.y, -Math.atan2(p.tx, p.ty)));
    }
    this.roof(branch.id, from, to, top);
    for (const side of [-1, 1]) {
      for (let s = from; s < to; s += 3) {
        const next = Math.min(to, s + 3);
        const p = path.at(s);
        const shape = (q: number): [number, number][] => {
          const [a, b] = [side * wide(q), side * (wide(q) + 2.6)];
          return side > 0 ? [[a, height], [b, height], [b, -0.2], [a, -0.2]] : [[b, height], [a, height], [a, -0.2], [b, -0.2]];
        };
        this.along(this.slot(p.x, p.y, true), path, s, next, 3, shape, s % 2 ? WALL : 0x434f69, s === from || next === to);
        const at = (q: number, h: number, o = 0): V3 => {
          const v = path.spot(q, side * (wide(q) - 0.05 - o));
          return [v.x, v.z + h, -v.y];
        };
        this.high.quad([at(s, 3.1), at(next, 3.1), at(next, 3.35), at(s, 3.35)], WARM, 0.95);
        this.shine.quad([at(s, 0.036, 0.4), at(next, 0.036, 0.4), at(next, 0.036, 4.4), at(s, 0.036, 4.4)], WARM, [0.3, 0.3, 0.12, 0.12]);
        if ((s - from) % 12 === 0) this.high.quad([at(s, 0.9), at(s + 1.2, 0.9), at(s + 1.2, 2.4), at(s, 2.4)], TEAL, 0.55);
      }
    }
    for (const s of [from, to]) {
      const p = path.at(s);
      const turn = -Math.atan2(p.tx, p.ty);
      const w = wide(s);
      this.high.box([p.x, height - 0.1, -p.y], [w * 2, 0.22, 0.3], turn, TEAL);
      for (const side of [-1, 1]) {
        const q = path.offsetPoint(s, side * w);
        this.high.box([q.x, height / 2, -q.y], [0.22, height, 0.3], turn, TEAL);
      }
    }
  }

  /** Тоннель и мост со своим светом: фонарей на них нет. */
  private covered({ x, y, z }: Edge): boolean {
    const branch = this.track.branches[0];
    const on = branch?.path.project(x, y);
    return z > 6 || (on !== undefined && on.distance < 9 && on.s > this.tunnel.from - 6 && on.s < this.tunnel.to + 6);
  }

  private buildLamps(): void {
    const { main } = this.track;
    const post = lamp(this.kit, 7, 2.6, 0x4a566e);
    for (const wall of this.track.walls) {
      if (wall.level === 1) continue;
      let i = 0;
      for (const p of this.posts(wall, 26)) {
        if (this.covered(p)) continue;
        const [x, y] = [p.x - p.ty * 0.9, p.y + p.tx * 0.9];
        // Стойка не должна встать на соседнюю дорогу.
        if (this.near(x, y).d < 0.5 && main.project(x, y, p.z).distance < main.at(main.project(x, y, p.z).s).halfWidth + 0.4) continue;
        const tint = i++ % 3 === 0 ? 0xbfe6ff : WARM;
        const turn = Math.atan2(-p.tx, p.ty);
        this.add(post, placed(x, y, turn, p.z));
        const head: V3 = [x + p.ty * 2.6, p.z + 7.28, -(y - p.tx * 2.6)];
        this.glow.box(head, [0.8, 0.07, 0.28], turn, tint, 1);
        this.shine.pool(x + p.ty * 3.4, y - p.tx * 3.4, (px, py) => this.floor(px, py, p.z), 9, tint, 0.2);
      }
    }
  }

  /** Высота того, на что падает свет: дороги или земли под ней. null — край подъёма, дальше пусто. */
  private floor(x: number, y: number, z: number): number | null {
    const at = locate(this.track, x, y, z);
    const off = Math.abs(at.offset) - pathOf(this.track, at.path).at(at.s).halfWidth;
    if (off < 0.4) return groundAt(this.track, at).z;
    return z < 0.5 ? -0.03 : null;
  }

  /** Кварталы: тёмные дома с окнами, на ближних вывески. */
  private buildCity(): void {
    const random = seeded(2027);
    const lights = windows();
    this.textures.push(lights);
    const facade = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0xffffff, emissiveMap: lights, emissiveIntensity: 0.85 });
    this.own.push(facade);
    const cells = new Map<string, { pos: number[]; normal: number[]; uv: number[]; color: number[] }>();
    const c = new THREE.Color();
    const wall = (points: readonly [V3, V3, V3, V3], normal: V3, uv: readonly number[], tint: number): void => {
      const key = `${Math.floor(points[0][0] / (CELL * 2))},${Math.floor(points[0][2] / (CELL * 2))}`;
      let cell = cells.get(key);
      if (!cell) cells.set(key, (cell = { pos: [], normal: [], uv: [], color: [] }));
      c.setHex(tint);
      for (const i of [0, 1, 2, 0, 2, 3]) {
        cell.pos.push(...points[i]);
        cell.normal.push(...normal);
        cell.uv.push(uv[i * 2], uv[i * 2 + 1]);
        cell.color.push(c.r, c.g, c.b);
      }
    };
    /** Дом с углами по сторонам света. */
    const house = (x: number, y: number, w: number, d: number, from: number, to: number, tint: number, shift: number): void => {
      const [X, Z] = [w / 2, d / 2];
      const at = (u: number, h: number, v: number): V3 => [x + u, h, -y + v];
      const m = FACADE.metres;
      const [v0, v1] = [from / m, to / m];
      const sides: [V3, V3, V3, V3, V3, number][] = [
        [at(-X, from, Z), at(X, from, Z), at(X, to, Z), at(-X, to, Z), [0, 0, 1], w],
        [at(X, from, -Z), at(-X, from, -Z), at(-X, to, -Z), at(X, to, -Z), [0, 0, -1], w],
        [at(X, from, Z), at(X, from, -Z), at(X, to, -Z), at(X, to, Z), [1, 0, 0], d],
        [at(-X, from, -Z), at(-X, from, Z), at(-X, to, Z), at(-X, to, -Z), [-1, 0, 0], d],
      ];
      sides.forEach(([p, q, r, s, n, len], i) => {
        // Окна начинаются с целого: рисунок у каждой стены свой.
        const u0 = (Math.floor(shift * 8) + i * 3) / FACADE.columns;
        const u1 = u0 + Math.max(1, Math.round((len / m) * FACADE.columns)) / FACADE.columns;
        wall([p, q, r, s], n, [u0, v0, u1, v0, u1, v1, u0, v1], tint);
      });
      wall([at(-X, to, Z), at(X, to, Z), at(X, to, -Z), at(-X, to, -Z)], [0, 1, 0], [0, 0, 0, 0, 0, 0, 0, 0], 0x2c374c);
    };
    const xs = this.beds.map((p) => p.x);
    const ys = this.beds.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs) - 120, Math.max(...xs) + 120, SHORE + 12, Math.max(...ys) + 120];
    const STEP = 17;
    for (let gx = x0; gx < x1; gx += STEP) {
      for (let gy = y0; gy < y1; gy += STEP) {
        const [x, y] = [gx + (random() - 0.5) * 4, gy + (random() - 0.5) * 4];
        const [w, d] = [8 + random() * 6.5, 8 + random() * 6.5];
        const [roll, tone, shift] = [random(), random(), random()];
        const out = this.near(x, y).d - Math.hypot(w, d) / 2;
        if (out < 1.4 || roll < 0.08) continue;
        // Не выше, чем далеко от дороги: дом не закроет машину ни в одном из видов.
        const height = Math.min(4 + out * 0.72, 46) * (0.55 + 0.45 * tone);
        const tint = [0x232d42, 0x2a3650, 0x1e3146, 0x303a55][Math.floor(shift * 4)];
        house(x, y, w, d, -0.1, height, tint, shift);
        if (tone > 0.5 && height > 12) house(x, y, w * 0.6, d * 0.6, height, height + 2.5 + 3 * roll, tint, tone);
        if (height > 9 && roll > 0.55) {
          // Светящийся карниз.
          const line = SIGNS[Math.floor(roll * 97) % SIGNS.length];
          for (const s of [-1, 1]) {
            this.glow.box([x, height + 0.1, -y + (s * d) / 2], [w, 0.16, 0.16], 0, line, 0.75);
            this.glow.box([x + (s * w) / 2, height + 0.1, -y], [0.16, 0.16, d], 0, line, 0.75);
          }
        }
        if (out < 26 && height > 5) this.signs(x, y, w, d, height, random);
      }
    }
    for (const cell of cells.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(cell.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(cell.normal, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(cell.uv, 2));
      g.setAttribute("color", new THREE.Float32BufferAttribute(cell.color, 3));
      this.mesh(g, facade);
    }
  }

  /** Вывеска на стене, которая смотрит на дорогу, и её отблеск перед домом. */
  private signs(x: number, y: number, w: number, d: number, height: number, random: () => number): void {
    const faces = [[0, -1, w, d], [0, 1, w, d], [1, 0, d, w], [-1, 0, d, w]] as const;
    let best = faces[0] as (typeof faces)[number];
    let near = Infinity;
    for (const f of faces) {
      const { d: gap } = this.near(x + f[0] * (w / 2 + 3), y + f[1] * (d / 2 + 3));
      if (gap < near) [near, best] = [gap, f];
    }
    const [nx, ny, width, depth] = best;
    const tint = SIGNS[Math.floor(random() * SIGNS.length)];
    const second = SIGNS[Math.floor(random() * SIGNS.length)];
    const kind = random();
    // Начало координат на стене: u вправо вдоль неё, h вверх.
    const at = (u: number, h: number, out = 0.12): V3 => [x + nx * (depth / 2 + out) - ny * u, h, -(y + ny * (depth / 2 + out) + nx * u)];
    const bar = (u0: number, h0: number, u1: number, h1: number, color: number, power = 1): void => this.glow.quad([at(u0, h0), at(u1, h0), at(u1, h1), at(u0, h1)], color, power);
    const h = Math.min(height - 1.2, 3.4 + random() * 3);
    const half = width * 0.36;
    if (kind < 0.35) {
      // Щит с рамкой и строками.
      const t = 0.14;
      for (const [a, b, c, e] of [[-half, h - 1.1, half, h - 1.1 + t], [-half, h + 1.1 - t, half, h + 1.1], [-half, h - 1.1, t - half, h + 1.1], [half - t, h - 1.1, half, h + 1.1]]) bar(a, b, c, e, tint);
      bar(-half + 0.5, h + 0.25, half * 0.55, h + 0.6, second);
      bar(-half + 0.5, h - 0.55, half * 0.1, h - 0.25, tint, 0.8);
    } else if (kind < 0.6) {
      // Вертикальная вывеска из блоков.
      const n = Math.max(2, Math.floor((height - 2) / 1.5));
      for (let i = 0; i < Math.min(6, n); i++) bar(half - 1.1, 1.6 + i * 1.5, half, 2.7 + i * 1.5, i % 2 ? second : tint, 0.9);
    } else if (kind < 0.8) {
      // Волна.
      for (let i = 0; i < 9; i++) {
        const u = (i / 9 - 0.5) * half * 2;
        const wave = Math.sin(i * 1.1) * 0.55;
        bar(u, h + wave - 0.12, u + (half * 2) / 9, h + wave + 0.12, tint);
      }
      bar(-half, h - 1.1, half, h - 0.98, second);
    } else {
      // Стрелки к дороге.
      for (let i = 0; i < 3; i++) {
        const u = (i - 1) * half * 0.6;
        for (const s of [-1, 1]) this.glow.quad([at(u - 0.5, h + s * 0.8), at(u - 0.1, h + s * 0.8), at(u + 0.6, h), at(u + 0.2, h)], i % 2 ? second : tint);
      }
    }
    // Светлый первый этаж.
    if (random() < 0.7) bar(-half, 0.4, half, 2.1, WARM, 0.42);
    const reach = Math.min(16, near + 11);
    const flat = (u: number, out: number): V3 => {
      const p = at(u, 0, out);
      return [p[0], 0.036, p[2]];
    };
    // К бокам и вдаль отблеск гаснет.
    for (const s of [-1, 1]) this.shine.quad([flat(0, 0.4), flat(s * half * 1.2, 0.4), flat(s * half * 1.8, reach), flat(0, reach)], tint, [0.24, 0, 0, 0]);
  }
}
