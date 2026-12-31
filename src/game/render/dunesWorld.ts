import * as THREE from "three";
import { seeded } from "../ai/random";
import type { Route } from "../ai/route";
import { MAIN, type Track } from "../sim/track";
import type { PortMaterials } from "./materials";
import { boulder, shrub } from "./quarryKit";
import { lamp, sign, solarPanel, startGate } from "./reliefKit";
import { ReliefWorld } from "./reliefWorld";
import { type Model, placed } from "./shapes";
import { dirtTile, fbm, noise, smoothstep } from "./textures";
import { PAINT, sharpTurns } from "./world";

const SAND = { light: 0xe9b878, mid: 0xd89a5c, dark: 0xb9703f, bed: 0xcfa27a };
const ROCK = { red: 0xb24e33, dark: 0x8c3b2b, pale: 0xd17a50 };
const CONCRETE = 0xcdbfa9;

/** Сухое русло тянется с юга на север: где его середина, полуширина и глубина, метры. */
const RIVER = { x: 58, bend: 11, half: 21, depth: 1.75, from: 44, full: 74 };
/** Солнечная станция: ряды панелей внутри круга, у стартовой прямой. */
const STATION = { x0: 18, x1: 168, y0: 19, y1: 58, stepX: 11, stepY: 9.5 };

/**
 * Песчаная долина: барханы, красные скалы, солнечная станция и сухое русло,
 * через которое прыгает трамплин.
 */
export class DunesWorld extends ReliefWorld {
  private readonly dirt = dirtTile();
  protected override readonly shoulder = [1.5, 17] as const;

  constructor(track: Track, routes: readonly Route[], materials: PortMaterials) {
    super(track, materials);
    const sand = new THREE.MeshLambertMaterial({ map: this.dirt, vertexColors: true });
    const loose = new THREE.MeshLambertMaterial({ map: this.dirt, color: 0xe6b070 });
    const road = materials.road.clone();
    road.color.setHex(0x8f7f74);
    road.onBeforeCompile = materials.road.onBeforeCompile;
    road.customProgramCacheKey = materials.road.customProgramCacheKey;
    this.own.push(sand, loose, road);
    this.surface = { road, rubber: materials.rubber, paint: materials.paint };

    this.buildLand(sand);
    this.buildRoad(routes, loose, 2.2);
    this.buildDrifts();
    this.buildBerms();
    this.buildRamp();
    this.buildSigns();
    this.buildStation();
    this.buildCorridor();
    this.scatter();
    this.buildMarkings(track);
    this.flush();
    for (const strip of track.strips) this.buildStrip(track, strip);
  }

  override dispose(): void {
    super.dispose();
    this.dirt.dispose();
  }

  /** Под трамплином земля проходит сама по себе: рампа стоит на своих стенах. */
  protected override bed(path: string, s: number, z: number): number | null {
    const lip = this.track.def.jumps?.[0]?.lip ?? Infinity;
    return path === MAIN && s > lip - 17 && s < lip + 1 ? null : z;
  }

  /** 1 — дно русла, 0 — берега. */
  private river(x: number, y: number): number {
    const middle = RIVER.x + RIVER.bend * Math.sin(y / 37);
    const edge = (noise(x / 9, y / 9) - 0.5) * 7;
    return smoothstep(RIVER.half + 6, RIVER.half - 5, Math.abs(x - middle) + edge) * smoothstep(RIVER.from, RIVER.full, y);
  }

  protected override wild(x: number, y: number, d: number): number {
    // Барханы: длинные гребни поперёк ветра, с одной стороны круче.
    const drift = noise(x / 60 + 3, y / 60 + 8) * 2.2;
    const wave = (x * 0.52 + y * 0.31) / 21 + drift;
    const saw = wave - Math.floor(wave);
    const dune = (saw < 0.72 ? saw / 0.72 : (1 - saw) / 0.28) * (1.4 + 5.2 * fbm(x / 55 + 20, y / 55, 3));
    // Красные столовые горы вдали.
    const mesa = smoothstep(0.55, 0.62, fbm(x / 78 + 71, y / 78 + 13, 3)) * smoothstep(38, 58, d) * (15 + 13 * noise(x / 90, y / 90 + 4));
    const step = Math.floor(mesa / 4.5) * 4.5 + smoothstep(0.55, 1, (mesa / 4.5) % 1) * 4.5;
    const { river } = { river: this.river(x, y) };
    const land = Math.min(Math.max(dune, step), Math.max(0.4, d * 0.62)) * (1 - this.station(x, y));
    return land * (1 - river) - RIVER.depth * river;
  }

  /** Под панелями ровно. */
  private station(x: number, y: number): number {
    return smoothstep(-8, 2, Math.min(x - STATION.x0, STATION.x1 - x, y - STATION.y0, STATION.y1 - y) + 6) * 0.92;
  }

  protected override soil(c: THREE.Color, x: number, y: number, h: number, up: number, d: number): void {
    const spot = 0.94 + 0.12 * noise(x / 4 + 5, y / 4 + 5);
    if (up < 0.74 && h > 3 && d > 30) {
      const layer = Math.sin(h * 1.5 + noise(x / 14, y / 14) * 2.4);
      c.setHex(layer > 0.3 ? ROCK.pale : layer < -0.4 ? ROCK.dark : ROCK.red);
    } else {
      // С подветренной стороны песок темнее, на гребнях светлее.
      c.setHex(SAND.mid).lerp(new THREE.Color(up < 0.93 ? SAND.dark : SAND.light), 0.55 * noise(x / 23, y / 23) + 0.2);
      c.lerp(new THREE.Color(SAND.bed), this.river(x, y) * 0.8);
      // Трещины на дне.
      if (this.river(x, y) > 0.8 && noise(x / 1.7, y / 1.7) > 0.72) c.multiplyScalar(0.86);
    }
    c.multiplyScalar(spot);
  }

  /** Песок намело на край асфальта, белая линия местами стёрта. */
  private buildDrifts(): void {
    const { paint, paths } = this;
    for (const { path } of paths) {
      for (const side of [-1, 1]) {
        const free = (s: number): boolean => {
          const at = path.offsetPoint(s, side * path.at(s).paved);
          return paths.every(({ path: p }) => {
            if (p === path) return true;
            const q = p.project(at.x, at.y);
            return q.distance > p.at(q.s).paved + 0.8;
          });
        };
        const width = (s: number): number => 0.1 + 1.7 * smoothstep(0.42, 0.8, fbm(s / 4.1 + side * 9, path.length, 3));
        for (let s = 0; s + 1 <= path.length; s += 1) {
          if (!free(s)) continue;
          const [a, b] = [path.at(s).paved, path.at(s + 1).paved];
          const quad = [path.spot(s, side * (a + 0.12)), path.spot(s, side * (a - width(s))), path.spot(s + 1, side * (b - width(s + 1))), path.spot(s + 1, side * (b + 0.12))];
          if (Math.abs(quad[0].z - quad[3].z) < 0.7) paint.quad(quad, 0.047, 0xd9a468);
        }
        for (let s = 2; s < path.length - 4; s += 4.4) if (free(s)) paint.along(path, s, 3, side * (path.at(s).paved - 0.45), 0.16, 0.044, PAINT.white);
      }
    }
  }

  /** Борт — песчаный вал с камнями и вехами. */
  private buildBerms(): void {
    const { kit } = this;
    const random = seeded(41);
    const lip = this.track.main.at(this.track.def.jumps?.[0]?.lip ?? 0);
    const onRamp = (p: { x: number; y: number; z: number }): boolean => p.z > 0.02 && Math.hypot(p.x - lip.x, p.y - lip.y) < 26;
    const rocks = [1, 2, 3, 4].map((n) => boulder(kit, n, [ROCK.red, ROCK.pale, ROCK.dark, 0xc58a5c][n - 1]));
    const pole = kit.model().box(0.1, 1.5, 0.1, 0xf3ead9, [0, 0.75, 0]).box(0.16, 0.34, 0.16, 0xf08a24, [0, 1.36, 0]);
    let i = 0;
    for (const wall of this.track.walls) {
      this.fence(wall, [[0.2, -0.05], [-0.12, 0.42], [-0.7, 0.62], [-1.5, 0.45], [-2.6, -0.45]], (k) => [SAND.mid, SAND.light, SAND.light, SAND.mid][k], false, onRamp);
      for (const p of this.posts(wall, 2.6)) {
        if (onRamp(p)) continue;
        const [x, y] = [p.x - p.ty * 0.62, p.y + p.tx * 0.62];
        if (random() < 0.55) this.add(rocks[i++ % rocks.length], placed(x, y, random() * 6.3, p.z + 0.24, 0.42 + random() * 0.34));
      }
      for (const p of this.posts(wall, 13)) if (!onRamp(p)) this.add(pole, placed(p.x - p.ty * 0.4, p.y + p.tx * 0.4, 0, p.z + 0.3));
    }
    const board = kit.chevron();
    for (const { s, side, board: here } of sharpTurns(this.track, 1 / 45, 11)) if (here) this.board(this.track.main, s, side, 2, board, 0.3);
  }

  /** Трамплин: бетонный клин с бортами, полосы разгона и поле приземления. */
  private buildRamp(): void {
    const jump = this.track.def.jumps?.[0];
    if (!jump) return;
    const { main } = this.track;
    const { paint } = this;
    const from = jump.lip - 18;
    const edge = (s: number): number => main.at(s).halfWidth;
    const top = main.ground(jump.lip - 0.01).z;
    const body = this.kit.model();
    this.along(body, main, from, jump.lip - 0.001, 3, (s) => [[-edge(s) - 0.4, -0.06], [edge(s) + 0.4, -0.06], [edge(s) + 0.4, -main.ground(s).z - 2.2], [-edge(s) - 0.4, -main.ground(s).z - 2.2]], (k) => (k === 0 ? CONCRETE : k === 2 ? 0x6e6257 : 0xb7a994));
    for (const side of [-1, 1]) {
      const a = (s: number): number => side * edge(s);
      const b = (s: number): number => side * (edge(s) + 0.4);
      this.along(body, main, from, jump.lip - 0.001, 1.5, (s) => (side > 0 ? [[a(s), 0.75], [b(s), 0.75], [b(s), -0.3], [a(s), -0.3]] : [[b(s), 0.75], [a(s), 0.75], [a(s), -0.3], [b(s), -0.3]]), CONCRETE);
    }
    const mid = main.at(jump.lip);
    this.slot(mid.x, mid.y).merge(body);
    // Передняя грань под срезом: жёлто-чёрные полосы, видно край.
    const n = 14;
    for (let i = 0; i < n; i++) {
      const [l, r] = [-edge(jump.lip) + (edge(jump.lip) * 2 * i) / n, -edge(jump.lip) + (edge(jump.lip) * 2 * (i + 1)) / n];
      paint.quad([main.offsetPoint(jump.lip - 0.75, l), main.offsetPoint(jump.lip - 0.75, r), main.offsetPoint(jump.lip - 0.05, r), main.offsetPoint(jump.lip - 0.05, l)].map((p, k) => ({ ...p, z: k < 2 ? main.ground(jump.lip - 0.75).z : top })), 0.05, i % 2 ? 0x24262a : 0xf2b52a);
    }
    // Стрелки разгона.
    for (const s of [jump.lip - 34, jump.lip - 24, jump.lip - 14]) {
      for (const side of [-1, 1]) paint.quad([main.spot(s, side * 2.4), main.spot(s + 1.2, side * 2.4), main.spot(s + 3.4, 0), main.spot(s + 2.2, 0)], 0.045, PAINT.white);
    }
    // Где приземляться: рамка из коротких полос.
    for (let s = jump.lip + 14; s < jump.lip + 34; s += 4) {
      for (const side of [-1, 1]) paint.along(main, s, 2.2, side * 4.4, 0.35, 0.045, 0xf2b52a);
    }
    for (const at of [jump.lip + 13, jump.lip + 35]) paint.along(main, at, 0.35, 0, 9.1, 0.045, 0xf2b52a);
  }

  private stand(s: number, offset: number, model: Model, tall = false): void {
    const { main } = this.track;
    const p = main.spot(s, offset);
    const { tx, ty } = main.at(s);
    this.add(model, placed(p.x, p.y, -Math.atan2(tx, ty), p.z), tall);
  }

  private buildSigns(): void {
    const { kit, track } = this;
    const jump = track.def.jumps?.[0];
    const { main, branches } = track;
    const { x, y, tx, ty, halfWidth } = main.at(0);
    this.add(startGate(kit, halfWidth + 1.4, 6.2, 0xf4ede0, 0xb24e33), placed(x, y, -Math.atan2(tx, ty)), true);
    if (!jump) return;
    const branch = branches[0];
    const at = jump.lip - 60;
    // Знак за шестьдесят метров до отрыва, стрелка объезда — там, где дорога ещё общая.
    this.stand(at, -branch.side * (main.at(at).halfWidth + 1.9), sign(kit, "jump"));
    this.stand(branch.from + 2, branch.side * (main.at(branch.from + 2).halfWidth + 2), sign(kit, "detour", branch.side));
    this.stand(jump.lip - 96, -branch.side * (main.at(jump.lip - 96).halfWidth + 2), sign(kit, "jump"));
  }

  /** Солнечная станция: ряды панелей, щитовая и вышка. */
  private buildStation(): void {
    const { kit } = this;
    const panel = solarPanel(kit);
    const free = (x: number, y: number, r: number): boolean => this.near(x, y).d > r;
    for (let y = STATION.y0; y <= STATION.y1; y += STATION.stepY) {
      for (let x = STATION.x0; x <= STATION.x1; x += STATION.stepX) {
        if (this.river(x, y) > 0.05 || !free(x, y, 7) || (x > 92 && x < 112 && y < 34)) continue;
        this.add(panel, placed(x, y, 0, this.land(x, y).h));
      }
    }
    const hut = kit.model();
    hut.box(9, 3.2, 5, 0xe9dfcf, [0, 1.6, 0], 0.08).box(9.6, 0.35, 5.6, 0xb24e33, [0, 3.35, 0], 0.05);
    hut.box(1.2, 2.1, 0.1, 0x5d6b73, [-2.4, 1.05, 2.53]).box(2.6, 1, 0.1, 0x2c4660, [1.8, 1.9, 2.53]);
    for (const x of [-3, 0, 3]) hut.box(1.4, 0.8, 1.2, 0xc3c8ca, [x, 3.9, -0.8], 0.06);
    this.add(hut, placed(102, 24, 0, 0), true);
    for (const x of [90, 114]) if (free(x, 25, 5)) this.add(kit.model().cylinder(1.5, 1.5, 3.4, 12, 0xe4dccd, [0, 1.7, 0]).cylinder(1.5, 0.4, 0.8, 12, 0xb24e33, [0, 3.8, 0]), placed(x, 25), true);
    const post = lamp(kit, 7, 2.2, 0x8a7c6c);
    for (let s = 12; s < 170; s += 32) {
      const { tx, ty, halfWidth } = this.track.main.at(s);
      const p = this.track.main.offsetPoint(s, halfWidth + 1.6);
      this.add(post, placed(p.x, p.y, Math.atan2(tx, -ty), 0));
    }
  }

  /** Каменный коридор: скалы по обе стороны, не выше, чем далеко от дороги. */
  private buildCorridor(): void {
    const { main } = this.track;
    const random = seeded(67);
    const kinds = [11, 12, 13, 14, 15].map((n) => boulder(this.kit, n, [ROCK.red, ROCK.dark, ROCK.pale, ROCK.red, 0xa1452f][n - 11]));
    for (let s = 545; s < 690; s += 2.6) {
      for (const side of [-1, 1]) {
        for (const row of [0, 1, 2]) {
          const size = (1.5 + row * 1.6) * (0.75 + random() * 0.6);
          const off = main.at(s).halfWidth + 3 + size + row * 4.2 + random() * 1.6;
          const p = main.offsetPoint(s + random() * 2, side * off);
          const { d, h } = this.land(p.x, p.y);
          if (d < size + 1.6 || random() < 0.25) continue;
          this.add(kinds[Math.floor(random() * kinds.length)], placed(p.x, p.y, random() * 6.3, h - 0.3, size), size > 2.4);
        }
      }
    }
  }

  private scatter(): void {
    const { kit } = this;
    const random = seeded(29);
    const stones = [21, 22, 23].map((n) => boulder(kit, n, [ROCK.red, ROCK.pale, 0xc08a5e][n - 21]));
    const bushes = [31, 32].map((n) => shrub(kit, n));
    const xs = this.beds.map((p) => p.x);
    const ys = this.beds.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs) - 60, Math.max(...xs) + 60, Math.min(...ys) - 60, Math.max(...ys) + 60];
    for (let i = 0; i < 850; i++) {
      const [x, y, kind, size] = [x0 + random() * (x1 - x0), y0 + random() * (y1 - y0), random(), random()];
      const { h, d } = this.land(x, y);
      if (d < 4 || d > 60 || this.station(x, y) > 0.2) continue;
      if (kind < 0.35) this.add(bushes[i % 2], placed(x, y, size * 6, h - 0.1, 0.7 + size * 0.7));
      else if (kind < 0.7) this.add(stones[i % 3], placed(x, y, size * 6, h - 0.15, Math.min(0.4 + size * size * 2.2, d * 0.3)));
    }
  }
}
