import * as THREE from "three";
import type { CarDef } from "../content/cars";
import type { TrapId } from "../content/weapons";
import { painted } from "./effects";

/** Видимый угол передних колёс при полном руле. */
const WHEEL_ANGLE = 0.45;

const GHOST_OPACITY = 0.4;
/** Мигание контура под защитой, раз в секунду. */
const BLINK_RATE = 7;

/** Машина из блоков: нос смотрит в -z. */
export class CarMesh {
  readonly group = new THREE.Group();
  private readonly front: THREE.Object3D[] = [];
  private readonly body: THREE.Material[] = [];
  private ghost = false;
  /** Точки крепления модулей: на крыше и сзади. */
  private readonly rear: Record<TrapId, THREE.Object3D>;
  /** Контур вокруг кузова: мигает, пока действует защита после пробоя. */
  private readonly outline: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;

  constructor(def: CarDef, paint: number) {
    const { width: w, length: l } = def;
    const box = (sx: number, sy: number, sz: number, color: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(sx, sy, sz),
        new THREE.MeshLambertMaterial({ color }),
      );
      this.body.push(mesh.material);
      mesh.position.set(0, y, z);
      this.group.add(mesh);
      return mesh;
    };
    // Модуль рисуется одним вызовом, сколько бы деталей в нём ни было.
    const mount = (name: string, y: number, z: number, parts: [THREE.BufferGeometry, number][]) => {
      const mesh = new THREE.Mesh(painted(parts), new THREE.MeshLambertMaterial({ vertexColors: true }));
      mesh.name = name;
      this.body.push(mesh.material);
      mesh.position.set(0, y, z);
      this.group.add(mesh);
      return mesh;
    };

    // Тень-пятно.
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(w + 0.7, l + 0.7).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    shadow.position.set(0.15, 0.07, 0.15);
    this.group.add(shadow);

    box(w, 0.6, l, paint, 0.75, 0);
    box(w * 0.86, 0.55, l * 0.5, 0x23262b, 1.3, 0.35);
    // Крупная контрастная деталь на крыше.
    box(w * 0.8, 0.12, l * 0.42, paint, 1.63, 0.4);
    box(0.5, 0.14, l * 0.42, 0x23262b, 1.64, 0.4);
    box(w * 0.9, 0.18, 0.12, 0xffffff, 0.85, -l / 2);
    box(w * 0.9, 0.18, 0.12, 0xd6322b, 0.9, l / 2);

    const tyre = new THREE.CylinderGeometry(0.42, 0.42, 0.36, 12).rotateZ(Math.PI / 2);
    const rubber = new THREE.MeshLambertMaterial({ color: 0x1b1d20 });
    this.body.push(rubber);
    for (const z of [-l * 0.31, l * 0.31]) {
      for (const x of [-w / 2 + 0.05, w / 2 - 0.05]) {
        const wheel = new THREE.Mesh(tyre, rubber);
        wheel.position.set(x, 0.42, z);
        this.group.add(wheel);
        if (z < 0) this.front.push(wheel);
      }
    }

    // Ракетная установка на крыше: две трубы.
    const launcher = [-0.32, 0.32].flatMap((x): [THREE.BufferGeometry, number][] => [
      [new THREE.CylinderGeometry(0.24, 0.24, 1.5, 8).rotateX(Math.PI / 2).translate(x, 0, 0), 0x3a3f46],
      [new THREE.ConeGeometry(0.17, 0.4, 8).rotateX(-Math.PI / 2).translate(x, 0, -0.85), 0xe0452b],
    ]);
    mount("mount-front", 1.95, 0.15, launcher);
    // Сзади бак масла или стопка мин.
    const oil = mount("mount-rear-oil", 1.25, l / 2 - 0.35, [
      [new THREE.CylinderGeometry(0.36, 0.36, 1.3, 10).rotateZ(Math.PI / 2), 0x4b3f73],
    ]);
    const discs = [-0.5, 0.5].flatMap((x): [THREE.BufferGeometry, number][] => [
      [new THREE.CylinderGeometry(0.4, 0.4, 0.3, 10).translate(x, 0, 0), 0x2a2d33],
      [new THREE.CylinderGeometry(0.16, 0.16, 0.16, 8).translate(x, 0.22, 0), 0xff5a36],
    ]);
    const mine = mount("mount-rear-mine", 1.15, l / 2 - 0.4, discs);
    this.rear = { oil, mine };
    this.setTrap("oil");

    // Вывернутая коробка чуть больше кузова видна только как кайма вокруг него.
    this.outline = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.7, 1.4, l + 0.7),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.BackSide }),
    );
    this.outline.position.y = 0.75;
    this.outline.visible = false;
    this.group.add(this.outline);
  }

  setTrap(trap: TrapId): void {
    this.rear.oil.visible = trap === "oil";
    this.rear.mine.visible = trap === "mine";
  }

  /** immune — сколько секунд защиты осталось, breached — броня ещё пробита. */
  setImmune(immune: number, breached: boolean): void {
    this.outline.visible = immune > 0 && (immune * BLINK_RATE) % 1 < 0.6;
    this.outline.material.color.setHex(breached ? 0xff3b24 : 0xffffff);
  }

  /** Полупрозрачная машина проходит сквозь остальных. */
  setGhost(ghost: boolean): void {
    if (ghost === this.ghost) return;
    this.ghost = ghost;
    for (const material of this.body) {
      material.transparent = ghost;
      material.opacity = ghost ? GHOST_OPACITY : 1;
    }
  }

  update(x: number, y: number, heading: number, steer: number): void {
    this.group.position.set(x, 0, -y);
    this.group.rotation.y = -heading;
    for (const wheel of this.front) wheel.rotation.y = -steer * WHEEL_ANGLE;
  }
}
