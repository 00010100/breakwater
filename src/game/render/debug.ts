import * as THREE from "three";
import type { Simulation } from "../sim/sim";
import type { CarState } from "../sim/types";

const TRAIL_SECONDS = 5;
const TRAIL_POINTS = TRAIL_SECONDS * 60;

/** Сколько отрезков хватает на все кузова и ловушки. */
const LINE_LIMIT = 4096;
const TINT = { body: [1, 1, 1], path: [1, 0.31, 0.64], oil: [0.7, 0.4, 1], mine: [1, 0.5, 0.1] } as const;
type Tint = readonly [number, number, number];
/** Сторон у круга мины. */
const SIDES = 16;

/**
 * Отладка: куда смотрит нос, куда едет машина и её след за последние 5 секунд,
 * контуры кузовов, путь бамперов за два такта, точка сброса и зона каждой ловушки.
 */
export class DebugOverlay {
  readonly group = new THREE.Group();
  private readonly nose: THREE.ArrowHelper;
  private readonly velocity: THREE.ArrowHelper;
  private readonly trail: THREE.Line;
  private readonly points = new Float32Array(TRAIL_POINTS * 3);
  private count = 0;
  private readonly field: THREE.LineSegments;
  private readonly at = new Float32Array(LINE_LIMIT * 6);
  private readonly tints = new Float32Array(LINE_LIMIT * 6);
  private lines = 0;
  /** Высота, на которой рисуются следующие отрезки. */
  private z = 0;
  /** Где машины были такт и два назад. */
  private readonly past: { x: number; y: number }[][] = [];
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
    const lines = new THREE.BufferGeometry();
    lines.setAttribute("position", new THREE.BufferAttribute(this.at, 3));
    lines.setAttribute("color", new THREE.BufferAttribute(this.tints, 3));
    this.field = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false }));
    this.field.frustumCulled = false;
    this.group.add(this.nose, this.velocity, this.trail, this.field);
    this.group.visible = false;
  }

  clear(): void {
    this.count = 0;
    this.past.length = 0;
  }

  private line(x0: number, y0: number, x1: number, y1: number, tint: Tint): void {
    if (this.lines >= LINE_LIMIT) return;
    this.at.set([x0, this.z + 0.12, -y0, x1, this.z + 0.12, -y1], this.lines * 6);
    this.tints.set([...tint, ...tint], this.lines * 6);
    this.lines += 1;
  }

  /** Прямоугольник вдоль heading. */
  private frame(x: number, y: number, heading: number, width: number, length: number, tint: Tint): void {
    const [s, c] = [Math.sin(heading), Math.cos(heading)];
    const corner = (a: number, b: number): [number, number] => [x + (c * a * width) / 2 + (s * b * length) / 2, y - (s * a * width) / 2 + (c * b * length) / 2];
    const four = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    four.forEach((p, i) => this.line(...p, ...four[(i + 1) % 4], tint));
  }

  /** Кузова и ловушки на этом такте. */
  drawField({ racers, arsenal: { traps } }: Simulation): void {
    if (!this.group.visible) return;
    this.lines = 0;
    racers.forEach(({ car, def }, i) => {
      this.z = car.z;
      this.frame(car.x, car.y, car.heading, def.width, def.length, TINT.body);
      const past = (this.past[i] ??= []);
      const [s, c] = [(Math.sin(car.heading) * def.length) / 2, (Math.cos(car.heading) * def.length) / 2];
      if (past[1]) for (const q of [-1, 1]) this.line(past[1].x + s * q, past[1].y + c * q, car.x + s * q, car.y + c * q, TINT.path);
      past.unshift({ x: car.x, y: car.y });
      past.length = Math.min(past.length, 2);
    });
    for (const { x, y, z, heading, def } of traps) {
      this.z = z;
      const tint = TINT[def.kind];
      // Крестик — точка сброса.
      for (const [dx, dy] of [[0.3, 0.3], [0.3, -0.3]]) this.line(x - dx, y - dy, x + dx, y + dy, tint);
      if (def.kind === "oil") this.frame(x, y, heading, def.width, def.length, tint);
      else for (let k = 0; k < SIDES; k++) {
        const [a, b] = [(k / SIDES) * Math.PI * 2, ((k + 1) / SIDES) * Math.PI * 2];
        this.line(x + Math.sin(a) * def.radius, y + Math.cos(a) * def.radius, x + Math.sin(b) * def.radius, y + Math.cos(b) * def.radius, tint);
      }
    }
    this.field.geometry.setDrawRange(0, this.lines * 2);
    for (const name of ["position", "color"]) this.field.geometry.attributes[name].needsUpdate = true;
  }

  /** Записать точку следа. Вызывать раз в такт. */
  record(car: CarState): void {
    if (this.count === TRAIL_POINTS) {
      this.points.copyWithin(0, 3);
      this.count--;
    }
    this.points.set([car.x, car.z + 0.1, -car.y], this.count * 3);
    this.count++;
  }

  update(car: CarState, x: number, y: number, heading: number, z = 0): void {
    if (!this.group.visible) return;
    this.nose.position.set(x, z + 1.9, -y);
    this.nose.setDirection(this.dir.set(Math.sin(heading), 0, -Math.cos(heading)));
    const speed = Math.hypot(car.vx, car.vy);
    this.velocity.visible = speed > 0.5;
    if (this.velocity.visible) {
      this.velocity.position.set(x, z + 1.9, -y);
      this.velocity.setDirection(this.dir.set(car.vx / speed, 0, -car.vy / speed));
      this.velocity.setLength(2 + speed * 0.3, 1, 0.7);
    }
    this.trail.geometry.setDrawRange(0, this.count);
    this.trail.geometry.attributes.position.needsUpdate = true;
  }
}
