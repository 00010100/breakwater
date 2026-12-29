import * as THREE from "three";
import type { CarState } from "../sim/types";
import { CameraRig } from "./camera";

// Сим x/y → мир x/-z. Нос машины при heading = 0 смотрит в -z.
const toWorld = (x: number, y: number, out: THREE.Vector3) => out.set(x, 0, -y);

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

const COLORS = {
  graphite: 0x2b2f36,
  asphalt: 0x3a3f47,
  roadYellow: 0xf2c230,
  water: 0x1fa3a3,
  cone: 0xff6a1a,
};

export const ARENA_HALF_SIZE = 150;

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly rig = new CameraRig();
  private readonly car: THREE.Group;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    // Базовый бюджет: DPR до 1,5.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setClearColor(COLORS.water);
    container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(30, 60, 20);
    this.scene.add(sun);

    this.buildArena();
    this.car = this.buildCar();
    this.scene.add(this.car);
    this.resize();
  }

  private buildArena(): void {
    const size = ARENA_HALF_SIZE * 2;

    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(2000, 2000),
      new THREE.MeshLambertMaterial({ color: COLORS.water }),
    );
    water.rotation.x = -Math.PI / 2;
    water.position.y = -0.4;
    this.scene.add(water);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshLambertMaterial({ color: COLORS.asphalt }),
    );
    ground.rotation.x = -Math.PI / 2;
    this.scene.add(ground);

    const grid = new THREE.GridHelper(size, size / 10, COLORS.roadYellow, 0x555b64);
    grid.position.y = 0.01;
    this.scene.add(grid);

    // Конусы-ориентиры, чтобы видеть скорость и поворот. Позиции детерминированы.
    const coneGeo = new THREE.ConeGeometry(0.35, 0.9, 10);
    const coneMat = new THREE.MeshLambertMaterial({ color: COLORS.cone });
    const count = 120;
    const cones = new THREE.InstancedMesh(coneGeo, coneMat, count);
    const m = new THREE.Matrix4();
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < count; i++) {
      const x = (rand() * 2 - 1) * (ARENA_HALF_SIZE - 5);
      const z = (rand() * 2 - 1) * (ARENA_HALF_SIZE - 5);
      m.makeTranslation(x, 0.45, z);
      cones.setMatrixAt(i, m);
    }
    this.scene.add(cones);
  }

  private buildCar(): THREE.Group {
    const group = new THREE.Group();

    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 0.7, 4.2),
      new THREE.MeshLambertMaterial({ color: COLORS.graphite }),
    );
    body.position.y = 0.55;
    group.add(body);

    // Крупная контрастная деталь на крыше, смещена к носу (-z).
    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, 0.35, 1.6),
      new THREE.MeshLambertMaterial({ color: COLORS.roadYellow }),
    );
    roof.position.set(0, 1.05, -0.4);
    group.add(roof);

    const nose = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 0.2, 0.4),
      new THREE.MeshLambertMaterial({ color: 0xffffff }),
    );
    nose.position.set(0, 0.75, -2.0);
    group.add(nose);

    return group;
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.rig.setAspect(w / Math.max(1, h));
  }

  /** Рисует кадр, интерполируя между предыдущим и текущим тактом. */
  render(prev: CarState, curr: CarState, alpha: number, frameSeconds: number): void {
    const x = lerp(prev.x, curr.x, alpha);
    const y = lerp(prev.y, curr.y, alpha);
    const heading = lerpAngle(prev.heading, curr.heading, alpha);

    toWorld(x, y, this.car.position);
    this.car.rotation.y = -heading;

    this.rig.update({ x, y, vx: curr.vx, vy: curr.vy }, frameSeconds);
    this.renderer.render(this.scene, this.rig.camera);
  }

  snapCamera(car: CarState): void {
    this.rig.snap(car);
  }
}
