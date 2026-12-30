import * as THREE from "three";
import { CRATE_HALF } from "../content/items";
import type { Racer } from "../sim/racer";
import type { Simulation } from "../sim/sim";
import { Batch, painted, ring } from "./effects";
import { mixRgb, Picture, type RGB, segment, smoothstep } from "./textures";

/** Рисуем чуть крупнее, чем он считается: с дороги важнее увидеть. Высота нижней грани над землёй, метры. */
const LOOK = { size: CRATE_HALF * 2.15, height: 0.34 };
/** За столько секунд ящик вырастает, когда появляется снова. */
const GROW_SECONDS = 0.35;
/** Подсветка основания: янтарная, как уголки. */
const GLOW = 0xffb52e;
const LIMIT = 16;
/** Ящик, который игроку сейчас не взять: слот занят или из ряда уже взял. */
const DULL = 0x6c727a;

/** Грань контейнера: рифлёная сталь, рама и белый знак вопроса. */
function face(): THREE.DataTexture {
  const n = 128;
  const pic = new Picture(n);
  pic.paint(0, 0, n, n, (u, v) => {
    const x = u * 2 - 1;
    const y = v * 2 - 1;
    const edge = Math.max(Math.abs(x), Math.abs(y));
    const rib = 0.5 + 0.5 * Math.cos(x * Math.PI * 7);
    const steel: RGB = [0.27 + 0.1 * rib, 0.34 + 0.11 * rib, 0.41 + 0.12 * rib];
    const frame: RGB = [0.16, 0.2, 0.25];
    const base = mixRgb(steel, frame, smoothstep(0.86, 0.9, edge));
    // Дуга сверху, короткая ножка и точка.
    const [ax, ay] = [x, y - 0.24];
    const a = Math.atan2(ay, ax);
    const arc = a > -0.75 || a < -Math.PI + 0.35 ? Math.abs(Math.hypot(ax, ay) - 0.3) : 9;
    const mark = 0.115 - Math.min(arc, segment(x, y, 0.21, 0.02, 0, -0.16), segment(x, y, 0, -0.16, 0, -0.3), Math.hypot(x, y + 0.56) - 0.02);
    const dark = mixRgb(base, [0.05, 0.07, 0.1], 0.85 * smoothstep(-0.075, -0.035, mark));
    return mixRgb(dark, [1, 1, 1], smoothstep(-0.02, 0.012, mark));
  });
  return pic.texture({ anisotropy: 4 });
}

/** Общие ящики. У всех содержимых вид один: что внутри, до подбора не узнать. */
export class CrateMesh {
  readonly group = new THREE.Group();
  private readonly bodies: Batch;
  private readonly corners: Batch;
  private readonly glow: Batch;
  private readonly batches: readonly Batch[];
  /** Сколько секунд каждый ящик уже стоит на виду, по рядам подряд. */
  private readonly shown: number[] = [];
  private clock = 0;

  constructor() {
    this.bodies = new Batch(new THREE.BoxGeometry(0.94, 0.94, 0.94).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ map: face(), emissive: 0x2a3138 }), LIMIT);
    const cube = (x: number, y: number, z: number): [THREE.BufferGeometry, number] => [
      new THREE.BoxGeometry(0.24, 0.24, 0.24).translate(x * 0.39, 0.5 + y * 0.39, z * 0.39),
      0xffa81c,
    ];
    const eight = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => cube(x, y, z))));
    this.corners = new Batch(painted(eight), new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x5a3200 }), LIMIT);
    this.glow = new Batch(ring(0.62), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false }), LIMIT);
    this.glow.mesh.renderOrder = 4;
    for (const { mesh } of [this.bodies, this.corners]) mesh.castShadow = false;
    this.batches = [this.glow, this.bodies, this.corners];
    this.group.add(...this.batches.map((b) => b.mesh));
  }

  clear(): void {
    this.shown.length = 0;
  }

  update({ crates, track }: Simulation, { race, fighter }: Racer, frameSeconds: number): void {
    this.clock += frameSeconds;
    for (const b of this.batches) b.begin();
    let n = 0;
    for (const row of crates.rows) {
      const { tx, ty } = track.main.at(row.at);
      const heading = Math.atan2(tx, ty);
      const mine = fighter.item === null && !race.pickups.includes(row.id) && race.finish === null;
      for (const { x, y, wait } of row.crates) {
        const i = n++;
        if (wait > 0) {
          this.shown[i] = 0;
          continue;
        }
        const age = (this.shown[i] ??= GROW_SECONDS) + frameSeconds;
        this.shown[i] = age;
        const grown = Math.min(1, age / GROW_SECONDS);
        const beat = Math.sin(this.clock * 2.4 + i * 1.3);
        const k = LOOK.size * grown;
        const h = LOOK.height + 0.07 * beat;
        this.bodies.add(x, y, h, heading, k, k, k, mine ? 0xffffff : DULL);
        this.corners.add(x, y, h, heading, k, k, k, mine ? 0xffffff : DULL);
        const r = (mine ? 1.6 + 0.12 * beat : 1.3) * grown;
        this.glow.add(x, y, 0.07, 0, r, 1, r, mine ? GLOW : DULL);
      }
    }
    for (const b of this.batches) b.end();
  }
}
