import * as THREE from "three";
import { FLOOR, type Footing } from "../sim/relief";
import { layOn } from "./effects";
import { smoothstep, Picture } from "./textures";

// То, что остаётся на трассе до конца заезда: крупные обломки, копоть, помятые
// борта. Только картинка: столкновений у этого нет. Всё, что лежит в одной
// клетке карты, рисуется вместе, а клетка за кадром не рисуется вовсе.

/** Сторона клетки, метры. */
const CELL = 64;
/** Сколько помещается в клетку. Больше — самое старое заменяется новым. */
const LIMIT = { parts: 36, burns: 28 };

interface Pile {
  group: THREE.Group;
  parts: THREE.InstancedMesh;
  burns: THREE.InstancedMesh;
  used: { parts: number; burns: number };
}

/** Деталь на земле: размеры, поворот вокруг вертикали и крен, радианы. */
export interface Part {
  x: number;
  y: number;
  h: number;
  heading: number;
  tilt: number;
  size: readonly [number, number, number];
  color: number;
}

function soot(): THREE.DataTexture {
  const n = 64;
  const pic = new Picture(n);
  pic.paint(0, 0, n, n, (u, v) => {
    const x = u * 2 - 1;
    const y = v * 2 - 1;
    const a = Math.atan2(y, x);
    const r = Math.hypot(x, y) * (1 + 0.1 * Math.sin(a * 7) + 0.07 * Math.sin(a * 13 + 1));
    return [0.03, 0.028, 0.03, 0.72 * (1 - smoothstep(0.25, 0.95, r))];
  });
  return pic.texture({ anisotropy: 1 });
}

export class Litter {
  readonly group = new THREE.Group();
  private readonly piles = new Map<string, Pile>();
  private readonly box = new THREE.BoxGeometry(1, 1, 1);
  private readonly disc = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  private readonly metal = new THREE.MeshLambertMaterial();
  private readonly black = new THREE.MeshBasicMaterial({ map: soot(), transparent: true, depthWrite: false });
  private readonly matrix = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly lean = new THREE.Euler();
  private readonly size = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  /** Новый заезд: дорога чистая. */
  clear(): void {
    for (const { group, parts, burns } of this.piles.values()) {
      parts.dispose();
      burns.dispose();
      group.removeFromParent();
    }
    this.piles.clear();
  }

  /** Сколько деталей и пятен лежит сейчас: для замеров. */
  get count(): number {
    return [...this.piles.values()].reduce((sum, { parts, burns }) => sum + parts.count + burns.count, 0);
  }

  part({ x, y, h, heading, tilt, size, color }: Part): void {
    const pile = this.pile(x, y);
    this.put(pile, "parts", x, y, h, heading, tilt, size);
    pile.parts.setColorAt((pile.used.parts - 1) % LIMIT.parts, this.tint.setHex(color));
    pile.parts.instanceColor!.needsUpdate = true;
  }

  /** Копоть от взрыва. */
  burn(x: number, y: number, radius: number, on: Readonly<Footing> = FLOOR): void {
    this.put(this.pile(x, y), "burns", x, y, on.z + 0.058, x * 7 + y * 3, 0, [radius, 1, radius], on);
  }

  private put(pile: Pile, kind: "parts" | "burns", x: number, y: number, h: number, heading: number, tilt: number, size: readonly [number, number, number], on: Readonly<Footing> = FLOOR): void {
    const mesh = pile[kind];
    const i = pile.used[kind]++ % LIMIT[kind];
    layOn(this.turn.setFromEuler(this.lean.set(0, -heading, tilt, "YXZ")), on);
    mesh.setMatrixAt(i, this.matrix.compose(this.at.set(x, h, -y), this.turn, this.size.set(...size)));
    mesh.count = Math.min(LIMIT[kind], pile.used[kind]);
    mesh.instanceMatrix.needsUpdate = true;
  }

  private pile(x: number, y: number): Pile {
    const [i, j] = [Math.floor(x / CELL), Math.floor(y / CELL)];
    const key = `${i},${j}`;
    let pile = this.piles.get(key);
    if (!pile) {
      const bounds = new THREE.Sphere(new THREE.Vector3((i + 0.5) * CELL, 0, -(j + 0.5) * CELL), CELL * 0.75 + 12);
      const batch = (geometry: THREE.BufferGeometry, material: THREE.Material, limit: number) => {
        const mesh = new THREE.InstancedMesh(geometry, material, limit);
        mesh.count = 0;
        // Границы заданы заранее: иначе клетка пересчитывала бы их после каждой детали.
        mesh.boundingSphere = bounds;
        return mesh;
      };
      const parts = batch(this.box, this.metal, LIMIT.parts);
      // Цвета заводим сразу: иначе материал соберётся без них.
      for (let k = 0; k < LIMIT.parts; k++) parts.setColorAt(k, this.tint.setHex(0xffffff));
      parts.receiveShadow = true;
      const burns = batch(this.disc, this.black, LIMIT.burns);
      burns.renderOrder = 2;
      pile = { group: new THREE.Group(), parts, burns, used: { parts: 0, burns: 0 } };
      pile.group.add(parts, burns);
      this.group.add(pile.group);
      this.piles.set(key, pile);
    }
    return pile;
  }
}
