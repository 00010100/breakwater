import * as THREE from "three";
import type { CarState } from "../sim/types";

const TRAIL_SECONDS = 5;
const TRAIL_POINTS = TRAIL_SECONDS * 60;

/** Отладка: куда смотрит нос, куда едет машина и её след за последние 5 секунд. */
export class DebugOverlay {
  readonly group = new THREE.Group();
  private readonly nose: THREE.ArrowHelper;
  private readonly velocity: THREE.ArrowHelper;
  private readonly trail: THREE.Line;
  private readonly points = new Float32Array(TRAIL_POINTS * 3);
  private count = 0;
  private readonly dir = new THREE.Vector3();

  constructor() {
    const zero = new THREE.Vector3();
    const forward = new THREE.Vector3(0, 0, -1);
    this.nose = new THREE.ArrowHelper(forward, zero, 5, 0xffffff, 1, 0.7);
    this.velocity = new THREE.ArrowHelper(forward, zero, 5, 0xff4fa3, 1, 0.7);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(this.points, 3));
    this.trail = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xff4fa3 }));
    this.trail.frustumCulled = false;
    this.group.add(this.nose, this.velocity, this.trail);
    this.group.visible = false;
  }

  clear(): void {
    this.count = 0;
  }

  /** Записать точку следа. Вызывать раз в такт. */
  record(car: CarState): void {
    if (this.count === TRAIL_POINTS) {
      this.points.copyWithin(0, 3);
      this.count--;
    }
    this.points.set([car.x, 0.1, -car.y], this.count * 3);
    this.count++;
  }

  update(car: CarState, x: number, y: number, heading: number): void {
    if (!this.group.visible) return;
    this.nose.position.set(x, 1.9, -y);
    this.nose.setDirection(this.dir.set(Math.sin(heading), 0, -Math.cos(heading)));
    const speed = Math.hypot(car.vx, car.vy);
    this.velocity.visible = speed > 0.5;
    if (this.velocity.visible) {
      this.velocity.position.set(x, 1.9, -y);
      this.velocity.setDirection(this.dir.set(car.vx / speed, 0, -car.vy / speed));
      this.velocity.setLength(2 + speed * 0.3, 1, 0.7);
    }
    this.trail.geometry.setDrawRange(0, this.count);
    this.trail.geometry.attributes.position.needsUpdate = true;
  }
}
