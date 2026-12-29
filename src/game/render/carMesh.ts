import * as THREE from "three";
import type { CarDef } from "../content/cars";

/** Видимый угол передних колёс при полном руле. */
const WHEEL_ANGLE = 0.45;

const GHOST_OPACITY = 0.4;

/** Машина из блоков: нос смотрит в -z. */
export class CarMesh {
  readonly group = new THREE.Group();
  private readonly front: THREE.Object3D[] = [];
  private readonly body: THREE.Material[] = [];
  private ghost = false;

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
