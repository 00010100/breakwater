import * as THREE from "three";
import { seeded } from "../ai/random";
import type { Route } from "../ai/route";
import type { Path } from "../sim/spline";
import { MAIN, type Track } from "../sim/track";
import type { PortMaterials } from "./materials";
import { boulder } from "./quarryKit";
import { lamp, pine, sign, startGate } from "./reliefKit";
import { type Edge, ReliefWorld } from "./reliefWorld";
import { type Model, placed, type V3 } from "./shapes";
import { dirtTile, fbm, noise, Picture, smoothstep } from "./textures";
import { sharpTurns, withWorldUv } from "./world";

const ROCK = { light: 0x8f99a8, mid: 0x6f7a8c, dark: 0x515c70, warm: 0x8a8078 };
const SNOW = 0xf1f5fb;
const GRASS = 0x6f7a62;
const STONE = 0xa7a59f;
const STEEL = 0xb9c2cc;

/** Виадук: от и до по главному пути, дно ущелья под ним, шаг опор, метры. */
const VIADUCT = { from: 752, to: 946, floor: -15, step: 24 };
/** Галерея в скале: высота потолка и сколько места колоннам нужно до открытой дороги, метры. */
const GALLERY = { height: 6.3, gap: 3 };
/** Туман: на какой высоте лежат его слои. */
const MIST = [-5.5, -8, -10.5];

/** Клочья тумана: рисунок — только прозрачность. */
function mistTile(size = 256): THREE.DataTexture {
  const pic = new Picture(size);
  pic.paint(0, 0, size, size, (u, v) => [1, 1, 1, 0.25 + 0.75 * smoothstep(0.3, 0.66, fbm(u * 5, v * 5, 5, 5, 307))]);
  return pic.texture({ repeat: true });
}

/**
 * Горный перевал на рассвете. Внутри круга гора, снаружи склон уходит вниз, в
 * туман. Последняя прямая идёт виадуком над ущельем.
 */
export class PassWorld extends ReliefWorld {
  private readonly dirt = dirtTile();
  private readonly mist = mistTile();
  private readonly layers: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  /** Точки главного пути: по ним видно, внутри круга место или снаружи. */
  private readonly ring: readonly { x: number; y: number }[];
  private readonly span: readonly { x: number; y: number }[];
  protected override readonly shoulder = [1.5, 14] as const;

  constructor(track: Track, routes: readonly Route[], materials: PortMaterials) {
    super(track, materials);
    const { main } = track;
    this.ring = Array.from({ length: Math.round(main.length / 5) }, (_, i) => main.at(i * 5));
    this.span = Array.from({ length: Math.round((VIADUCT.to - VIADUCT.from) / 4) }, (_, i) => main.at(VIADUCT.from + i * 4));
    const rock = new THREE.MeshLambertMaterial({ map: this.dirt, vertexColors: true });
    const verge = new THREE.MeshLambertMaterial({ map: this.dirt, color: 0x8b8c8c });
    const road = materials.road.clone();
    road.color.setHex(0x7d8390);
    road.onBeforeCompile = materials.road.onBeforeCompile;
    road.customProgramCacheKey = materials.road.customProgramCacheKey;
    this.own.push(rock, verge, road);
    this.surface = { road, rubber: materials.rubber, paint: materials.paint };

    this.buildLand(rock, 104);
    this.buildRoad(routes, verge, 1.6);
    this.buildRails();
    this.buildViaduct();
    this.buildGallery();
    this.buildSigns();
    this.scatter();
    this.buildMarkings(track);
    this.flush();
    for (const strip of track.strips) this.buildStrip(track, strip);
    this.buildMist();
    const light = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.own.push(light);
    if (!this.glow.empty) this.group.add(new THREE.Mesh(this.glow.geometry(), light));
  }

  override dispose(): void {
    super.dispose();
    this.dirt.dispose();
    this.mist.dispose();
  }

  override update(used: readonly string[], frameSeconds: number): void {
    super.update(used, frameSeconds);
    // Слои плывут в разные стороны, поэтому туман шевелится. Рисунок у них общий, сдвигаем сами слои.
    const t = this.materials.uniforms.time.value;
    this.layers.forEach((mesh, i) => {
      mesh.position.x = Math.sin(t * 0.021 + i * 2) * 26;
      mesh.position.z = Math.cos(t * 0.017 + i) * 22;
      mesh.updateMatrix();
    });
  }

  /** Под виадуком земли нет: там ущелье. */
  protected override bed(path: string, s: number, z: number): number | null {
    return path === MAIN && s > VIADUCT.from && s < VIADUCT.to ? null : z;
  }

  /** Внутри круга гора, снаружи обрыв. */
  private inside(x: number, y: number): boolean {
    let odd = false;
    const { ring } = this;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i], ring[j]];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
    }
    return odd;
  }

  /** Метры до середины виадука. */
  private toSpan(x: number, y: number): number {
    let best = Infinity;
    for (const p of this.span) best = Math.min(best, (p.x - x) ** 2 + (p.y - y) ** 2);
    return Math.sqrt(best);
  }

  protected override wild(x: number, y: number, d: number): number {
    const rough = fbm(x / 24 + 11, y / 24 + 5, 4);
    const valley = VIADUCT.floor + 4 * rough;
    if (this.inside(x, y)) {
      // Не выше, чем далеко от дороги: вершина не закрывает машину. У виадука гора обрывается в ущелье.
      const gap = smoothstep(16, 58, this.toSpan(x, y));
      const peak = Math.min(7 + d * 0.62 * (0.75 + rough * 0.6), 34);
      return valley + (peak - valley) * gap;
    }
    const slope = this.near(x, y).z - d * (0.62 + rough * 0.4);
    // За туманом поднимаются соседние вершины. Виадук — тоже дорога, хотя земли под ним нет.
    const away = Math.min(d, this.toSpan(x, y) - 8);
    const ridge = Math.min(Math.max(0, away - 66) * 0.75, Math.max(0, fbm(x / 80 + 31, y / 80 + 17, 4) - 0.4) * 190);
    return Math.max(slope, valley) + ridge;
  }

  protected override soil(c: THREE.Color, x: number, y: number, h: number, up: number, d: number): void {
    const spot = 0.94 + 0.12 * noise(x / 4 + 5, y / 4 + 5);
    if (up < 0.8) {
      const layer = Math.sin(h * 1.1 + noise(x / 12, y / 12) * 3);
      c.setHex(layer > 0.4 ? ROCK.light : layer < -0.3 ? ROCK.dark : ROCK.mid);
    } else {
      c.setHex(GRASS).lerp(new THREE.Color(ROCK.warm), smoothstep(0.35, 0.7, noise(x / 13, y / 13)));
      // Снег лежит выше, у дороги его счистили.
      const snow = smoothstep(4, 11, h + (noise(x / 9, y / 9) - 0.5) * 7) * smoothstep(1, 5, d);
      c.lerp(new THREE.Color(SNOW), snow * smoothstep(0.8, 0.9, up));
    }
    c.multiplyScalar(spot);
  }

  private onSpan(p: Edge): boolean {
    return p.z < 0.3 && this.toSpan(p.x, p.y) < 10;
  }

  /** Отбойник на столбиках, на виадуке каменный парапет. */
  private buildRails(): void {
    const { kit } = this;
    const post = kit.model().box(0.14, 0.95, 0.14, 0x6a727c, [0, 0.4, 0]);
    const mark = kit.model().box(0.16, 0.2, 0.05, 0xf2b52a, [0, 0, 0]);
    for (const wall of this.track.walls) {
      this.fence(wall, [[-0.1, 0.32], [0.02, 0.44], [-0.05, 0.6], [0.02, 0.74], [-0.1, 0.86], [-0.16, 0.86], [-0.16, 0.32]], (k) => (k === 1 || k === 3 ? 0x98a2ae : STEEL), false, (p) => this.onSpan(p));
      this.fence(wall, [[0, -0.05], [0, 0.85], [-0.12, 1], [-0.62, 1], [-0.74, 0.85], [-0.74, -0.8]], (k, i) => (k === 2 ? 0xc4c1ba : i % 3 ? STONE : 0x99968f), false, (p) => !this.onSpan(p));
      let i = 0;
      for (const p of this.posts(wall, 4)) {
        const turn = Math.atan2(p.ty, p.tx);
        if (!this.onSpan(p)) this.add(post, placed(p.x - p.ty * 0.24, p.y + p.tx * 0.24, turn, p.z));
        if (i++ % 4 === 0) this.add(mark, placed(p.x + p.ty * 0.03, p.y - p.tx * 0.03, turn, p.z + 0.62));
      }
    }
    const board = kit.chevron();
    for (const { s, side, board: here } of sharpTurns(this.track, 1 / 32, 8)) if (here) this.board(this.track.main, s, side, 1.4, board, 0.2);
  }

  /** Каменный виадук: полотно, арки между опорами. */
  private buildViaduct(): void {
    const { main } = this.track;
    const { from, to, floor, step } = VIADUCT;
    const half = (s: number): number => main.at(s).halfWidth + 0.7;
    for (let s = from - 6; s < to + 6; s += 12) {
      const next = Math.min(to + 6, s + 12);
      const p = main.at(s);
      this.along(this.slot(p.x, p.y), main, s, next, 4, (q) => [[-half(q), -0.05], [half(q), -0.05], [half(q), -1.5], [-half(q), -1.5]], (k) => (k === 0 ? 0x8d8a84 : STONE), false);
    }
    const n = Math.round((to - from) / step);
    for (let i = 0; i <= n; i++) {
      const s = from + ((to - from) * i) / n;
      const p = main.at(s);
      const w = half(s) * 2 - 0.6;
      const pillar = this.kit.model();
      const height = -1.4 - floor;
      pillar.box(w, height, 2.6, STONE, [0, floor + height / 2, 0], 0.15);
      pillar.box(w + 0.9, 0.7, 3.6, 0xbcb9b2, [0, -2.1, 0], 0.1);
      this.add(pillar, placed(p.x, p.y, -Math.atan2(p.tx, p.ty)));
      if (i === n) break;
      // Арка видна сбоку: свод из клиньев под полотном.
      const end = from + ((to - from) * (i + 1)) / n;
      const arch = (t: number): number => -1.5 - 5.2 * (2 * t - 1) ** 2;
      for (const side of [-1, 1]) {
        for (let k = 0; k < 8; k++) {
          const [a, b] = [k / 8, (k + 1) / 8];
          const at = (t: number, z: number): V3 => {
            const q = main.offsetPoint(s + (end - s) * t, side * (half(s) - 0.35));
            return [q.x, z, -q.y];
          };
          const face = [at(a, arch(a)), at(b, arch(b)), at(b, -1.45), at(a, -1.45)] as const;
          const slot = this.slot(p.x, p.y);
          const tint = k % 2 ? 0x99968f : STONE;
          if (side > 0) slot.quad(...face, tint);
          else slot.quad(face[3], face[2], face[1], face[0], tint);
        }
      }
    }
  }

  /** Галерея: слева скала, справа колонны и вид на склон, сверху плита со снегом. */
  private buildGallery(): void {
    const branch = this.track.branches[0];
    if (!branch) return;
    const { path } = branch;
    const { height } = GALLERY;
    const { from, to } = this.apart(branch, GALLERY.gap);
    const w = (s: number): number => path.at(s).halfWidth;
    // Гора со стороны, которая дальше от открытой дороги.
    const hill = branch.side;
    const random = seeded(83);
    const flip = (points: [number, number][]): [number, number][] => (hill > 0 ? points.map(([o, h]): [number, number] => [o, h]) : points.map(([o, h]): [number, number] => [-o, h]).reverse());
    const top = this.kit.model();
    this.along(top, path, from, to, 4, (s) => flip([[-w(s) - 1.6, height + 0.5], [w(s) + 1, height + 1.5], [w(s) + 1, height], [-w(s) - 1.6, height - 0.1]]), (k) => (k === (hill > 0 ? 0 : 2) ? SNOW : STONE));
    this.roof(branch.id, from, to, top);
    for (let s = from; s < to; s += 4) {
      const next = Math.min(to, s + 4);
      const p = path.at(s);
      const bump = [random(), random(), random()];
      // Стена скалы и насыпь над ней, которая переходит в склон.
      this.along(
        this.slot(p.x, p.y, true),
        path,
        s,
        next,
        4,
        (q) => flip([[w(q) + 0.7, height + 1.2], [w(q) + 5, height + 2.2], [w(q) + 13, height + 1.4], [w(q) + 13, -4], [w(q) + 0.4 + 0.3 * bump[0], -0.4], [w(q) + 0.7 + 0.5 * bump[1], height * 0.5]]),
        (k) => (k === (hill > 0 ? 0 : 4) || k === (hill > 0 ? 1 : 3) ? (bump[2] > 0.3 ? SNOW : ROCK.light) : bump[1] > 0.5 ? ROCK.mid : ROCK.dark),
        s === from || next === to,
      );
      const q = path.spot(s, -hill * (w(s) + 0.55));
      this.add(this.kit.model().box(0.75, height, 0.9, s % 8 ? STONE : 0xb7b4ad, [0, height / 2, 0], 0.08), placed(q.x, q.y, -Math.atan2(p.tx, p.ty), q.z), true);
      const lampAt = path.spot(s + 2, hill * (w(s) + 0.2));
      this.glow.box([lampAt.x, lampAt.z + 4, -lampAt.y], [0.12, 0.3, 1.2], -Math.atan2(p.tx, p.ty), 0xffdca0, 1);
    }
    this.lintel(path, from, hill, height);
    this.lintel(path, to, hill, height);
  }

  /** Рамка въезда в галерею. */
  private lintel(path: Path, s: number, hill: number, height: number): void {
    const { tx, ty, halfWidth } = path.at(s);
    const p = path.spot(s, 0);
    const model = this.kit.model();
    for (const x of [-halfWidth - 0.7, halfWidth + 0.7]) model.box(1.2, height + 0.8, 1.2, 0xbcb9b2, [x, height / 2, 0], 0.1);
    model.box(halfWidth * 2 + 2.8, 1.3, 1.3, 0xbcb9b2, [0, height + 0.7, 0], 0.1);
    model.box(halfWidth * 2 + 3, 0.3, 1.5, SNOW, [hill * 0.1, height + 1.5, 0], 0.1);
    this.add(model, placed(p.x, p.y, -Math.atan2(tx, ty), p.z), true);
  }

  private stand(path: Path, s: number, offset: number, model: Model): void {
    const p = path.spot(s, offset);
    const { tx, ty } = path.at(s);
    this.add(model, placed(p.x, p.y, -Math.atan2(tx, ty), p.z));
  }

  private buildSigns(): void {
    const { kit, track } = this;
    const { main, branches } = track;
    const start = main.at(0);
    this.add(startGate(kit, start.halfWidth + 1.4, 6.2, 0x4d6a8c, 0x26303c), placed(start.x, start.y, -Math.atan2(start.tx, start.ty)), true);
    // Поворот за гребнем: знаки стоят до вершины и на ней, видно их ещё с подъёма.
    const crest = track.def.sections.find((q) => q.from > 300 && q.from < 340)?.from ?? 330;
    const bend = Math.sign([...Array(12).keys()].reduce((sum, i) => sum + main.at(crest + 85 + i * 5).curvature, 0)) as 1 | -1;
    for (const s of [crest + 8, crest + 46]) for (const side of [-1, 1]) this.stand(main, s, side * (main.at(s).halfWidth + 1.8), sign(kit, "turn", bend));
    for (const b of branches) this.stand(main, b.from - 14, b.side * (main.at(b.from - 14).halfWidth + 1.8), sign(kit, "detour", b.side));
    const post = lamp(kit, 7, 2.4, 0x6a727c);
    for (let s = 16; s < 180; s += 34) {
      const { tx, ty, halfWidth } = main.at(s);
      const p = main.spot(s, -halfWidth - 1.2);
      this.add(post, placed(p.x, p.y, Math.atan2(-tx, ty), p.z));
    }
  }

  private scatter(): void {
    const { kit } = this;
    const random = seeded(37);
    const trees = [3.4, 4.6, 5.6].flatMap((h) => [pine(kit, h, 0x33503f, SNOW), pine(kit, h, 0x3d5a45, null)]);
    const stones = [41, 42, 43].map((n) => boulder(kit, n, [ROCK.light, ROCK.mid, ROCK.warm][n - 41]));
    const xs = this.ring.map((p) => p.x);
    const ys = this.ring.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs) - 45, Math.max(...xs) + 45, Math.min(...ys) - 45, Math.max(...ys) + 45];
    const gallery = this.track.branches[0]?.path;
    for (let i = 0; i < 1150; i++) {
      const [x, y, kind, size] = [x0 + random() * (x1 - x0), y0 + random() * (y1 - y0), random(), random()];
      const { h, d } = this.land(x, y);
      if (d < 4.5 || d > 60 || h < -9 || this.toSpan(x, y) < 14) continue;
      if (gallery && gallery.project(x, y).distance < 20) continue;
      const slope = Math.abs(this.land(x + 1.5, y).h - h) + Math.abs(this.land(x, y + 1.5).h - h);
      if (kind < 0.55 && slope < 2.2) this.add(trees[(i % 3) * 2 + (h > 5 || random() < 0.3 ? 0 : 1)], placed(x, y, size * 6, h - 0.2, Math.min(1.15, 0.45 + d * 0.06) * (0.8 + size * 0.4)), true);
      else if (kind > 0.6) this.add(stones[i % 3], placed(x, y, size * 6, h - 0.2, Math.min(0.5 + size * size * 2.4, d * 0.3)));
    }
  }

  private buildMist(): void {
    const middle = { x: 75, y: 105 };
    MIST.forEach((z, i) => {
      const g = withWorldUv(new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2).translate(middle.x, z, -middle.y), 170 - i * 34);
      const material = new THREE.MeshBasicMaterial({ map: this.mist, color: [0xf2f0f0, 0xe3e8f0, 0xd3dcea][i], transparent: true, opacity: [0.5, 0.72, 0.95][i], depthWrite: false });
      this.own.push(material);
      const mesh = new THREE.Mesh(g, material);
      mesh.renderOrder = -1 - i;
      this.layers.push(mesh);
      this.group.add(mesh);
    });
  }
}
