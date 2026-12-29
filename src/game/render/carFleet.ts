import * as THREE from "three";
import type { TrapId } from "../content/weapons";
import { buildCar, type CarModels, repaint, WHEEL } from "./carModel";
import { buildLivery } from "./livery";

/** Видимый угол передних колёс при полном руле. */
const WHEEL_ANGLE = 0.45;
const GHOST_OPACITY = 0.42;
/** Мигание контура под защитой, раз в секунду. */
const BLINK_RATE = 7;
/** Крен и клевок кузова: радиан на м/с² и предел. */
const LEAN = { roll: 0.006, pitch: 0.005, limit: 0.075, rate: 9 };
const TRAP_IDS: readonly TrapId[] = ["oil", "mine"];

/** Как нарисовать машину в этом кадре. */
export interface CarPose {
  x: number;
  y: number;
  heading: number;
  steer: number;
  /** Скорость в мировых координатах, м/с. */
  vx: number;
  vy: number;
  trap: TrapId;
  /** Полупрозрачная машина проходит сквозь остальных. */
  ghost: boolean;
  /** Сколько секунд защиты осталось. */
  immune: number;
  breached: boolean;
}

interface Body {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  outline: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  spin: number;
  vx: number;
  vy: number;
  roll: number;
  pitch: number;
}

/**
 * Машины заезда. Кузов с оружием — один вызов на машину, все колёса и все тени
 * — по одному на всех. Модель общая, у каждой машины свои только цвета вершин.
 */
export class CarFleet {
  readonly group = new THREE.Group();
  private readonly models: CarModels;
  private readonly bodies: Body[];
  private readonly wheels: THREE.InstancedMesh;
  private readonly ghostWheels: THREE.InstancedMesh;
  private readonly shadows: THREE.InstancedMesh;
  private readonly shape: Record<TrapId, THREE.BufferGeometry>;
  /** По геометрии на ловушку для каждой машины: общие вершины, свои цвета. */
  private readonly painted: Record<TrapId, THREE.BufferGeometry>[] = [];
  private colors: readonly number[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly euler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly q = new THREE.Quaternion();
  private readonly at = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  /** sun — направление на солнце: тени ложатся от него. */
  constructor(count: number, sun: THREE.Vector3) {
    const livery = buildLivery(512, true);
    this.models = buildCar(livery, "race");
    const { body, traps, wheel, shadow } = this.models;
    const whole = (trap: TrapId): THREE.BufferGeometry => {
      const g = body.build();
      const t = traps[trap].build();
      const joined = new THREE.BufferGeometry();
      for (const name of ["position", "normal", "uv"]) {
        const a = g.attributes[name];
        const b = t.attributes[name];
        const data = new Float32Array(a.array.length + b.array.length);
        data.set(a.array);
        data.set(b.array, a.array.length);
        joined.setAttribute(name, new THREE.BufferAttribute(data, a.itemSize));
      }
      return joined;
    };
    this.shape = { oil: whole("oil"), mine: whole("mine") };

    const map = livery.texture;
    this.bodies = Array.from({ length: count }, () => {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({ map, vertexColors: true }));
      mesh.receiveShadow = true;
      // Силуэт больше кузова рисуется до машин и не пишет глубину: от него
      // остаётся только кайма вокруг кузова.
      const outline = new THREE.Mesh(shadow, new THREE.MeshBasicMaterial({ depthWrite: false }));
      outline.scale.set(1.3, 1.08, 1.14);
      outline.visible = false;
      outline.renderOrder = 1;
      mesh.renderOrder = 2;
      this.group.add(mesh, outline);
      return { mesh, outline, spin: 0, vx: 0, vy: 0, roll: 0, pitch: 0 };
    });

    const rubber = new THREE.MeshLambertMaterial({ map, vertexColors: true });
    const faint = new THREE.MeshLambertMaterial({ map, vertexColors: true, transparent: true, opacity: GHOST_OPACITY });
    const tyre = wheel.build();
    const batch = (g: THREE.BufferGeometry, material: THREE.Material, limit: number) => {
      const mesh = new THREE.InstancedMesh(g, material, limit);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      return mesh;
    };
    this.wheels = batch(tyre, rubber, count * 4);
    this.wheels.receiveShadow = true;
    this.ghostWheels = batch(tyre, faint, count * 4);
    this.shadows = batch(shadow, shadowMaterial(sun), count);
    this.shadows.renderOrder = 4;
  }

  /** Цвета машин по номерам. Модели не пересобираются. */
  setColors(colors: readonly number[]): void {
    colors.forEach((color, i) => {
      if (this.colors[i] === color) return;
      const { body, traps } = this.models;
      const paint = repaint(body, color);
      const own = (trap: TrapId): THREE.BufferGeometry => {
        const g = new THREE.BufferGeometry();
        for (const name of ["position", "normal", "uv"]) g.setAttribute(name, this.shape[trap].attributes[name]);
        const data = new Float32Array(paint.length + traps[trap].color.length);
        data.set(paint);
        data.set(traps[trap].color, paint.length);
        g.setAttribute("color", new THREE.BufferAttribute(data, 3));
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.1, 0), 2.9);
        return g;
      };
      const old = this.painted[i];
      this.painted[i] = { oil: own("oil"), mine: own("mine") };
      this.bodies[i].mesh.geometry = this.painted[i].oil;
      // Общие вершины остаются в других геометриях, освобождаются только цвета.
      if (old) for (const trap of TRAP_IDS) old[trap].dispose();
    });
    this.colors = [...colors];
  }

  /** Новый заезд: кузова ровно, без следов прошлого крена. */
  reset(): void {
    for (const b of this.bodies) Object.assign(b, { vx: 0, vy: 0, roll: 0, pitch: 0 });
  }

  update(poses: readonly CarPose[], frameSeconds: number): void {
    let solid = 0;
    let faint = 0;
    let shaded = 0;
    poses.forEach((p, i) => {
      const b = this.bodies[i];
      const { mesh, outline } = b;
      const forward = p.vx * Math.sin(p.heading) + p.vy * Math.cos(p.heading);
      this.lean(b, p, frameSeconds);

      mesh.geometry = this.painted[i][p.trap];
      const { material } = mesh;
      if (material.transparent !== p.ghost) {
        material.transparent = p.ghost;
        material.opacity = p.ghost ? GHOST_OPACITY : 1;
        material.needsUpdate = true;
      }
      mesh.position.set(p.x, 0, -p.y);
      mesh.rotation.set(b.pitch, -p.heading, b.roll, "YXZ");

      outline.visible = p.immune > 0 && (p.immune * BLINK_RATE) % 1 < 0.6;
      outline.position.copy(mesh.position).setY(-0.06);
      outline.rotation.copy(mesh.rotation);
      outline.material.color.setHex(p.breached ? 0xff3b24 : 0xffffff);

      b.spin = (b.spin - (forward * frameSeconds) / WHEEL.radius) % (Math.PI * 2);
      this.at.set(p.x, 0, -p.y);
      this.m.compose(this.at, this.q.setFromEuler(this.euler.set(0, -p.heading, 0)), this.one);
      if (!p.ghost) this.shadows.setMatrixAt(shaded++, this.m);
      const batch = p.ghost ? this.ghostWheels : this.wheels;
      for (const z of [-1, 1]) {
        for (const x of [-1, 1]) {
          const turn = z < 0 ? -p.steer * WHEEL_ANGLE : 0;
          // Левые колёса развёрнуты диском наружу, крутятся в ту же сторону.
          this.euler.set(x > 0 ? b.spin : -b.spin, turn + (x > 0 ? 0 : Math.PI), 0);
          this.at.set(x * WHEEL.x, WHEEL.radius, z * WHEEL.z);
          this.local.compose(this.at, this.q.setFromEuler(this.euler), this.one).premultiply(this.m);
          batch.setMatrixAt(p.ghost ? faint++ : solid++, this.local);
        }
      }
    });
    for (const [mesh, used] of [[this.wheels, solid], [this.ghostWheels, faint], [this.shadows, shaded]] as const) {
      mesh.count = used;
      mesh.visible = used > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Кузов кренится наружу поворота и клюёт на торможении. Физики не касается. */
  private lean(b: Body, p: CarPose, dt: number): void {
    if (dt <= 0) return;
    const ax = (p.vx - b.vx) / dt;
    const ay = (p.vy - b.vy) / dt;
    b.vx = p.vx;
    b.vy = p.vy;
    const s = Math.sin(p.heading);
    const c = Math.cos(p.heading);
    const clamp = (v: number) => Math.max(-LEAN.limit, Math.min(LEAN.limit, v));
    const k = 1 - Math.exp(-LEAN.rate * dt);
    b.roll += (clamp((ax * c - ay * s) * LEAN.roll) - b.roll) * k;
    b.pitch += (clamp((ax * s + ay * c) * LEAN.pitch) - b.pitch) * k;
  }
}

/**
 * Тень: силуэт машины, сплющенный на землю вдоль лучей солнца. Трафарет
 * не даёт граням силуэта затемнить одно место дважды.
 */
function shadowMaterial(sun: THREE.Vector3): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uSlope: { value: new THREE.Vector2(sun.x / sun.y, sun.z / sun.y) } },
    vertexShader: /* glsl */ `
      uniform vec2 uSlope;
      void main() {
        vec4 p = modelMatrix * instanceMatrix * vec4(position, 1.0);
        p.xz -= uSlope * p.y;
        p.y = 0.07;
        gl_Position = projectionMatrix * viewMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      void main() {
        gl_FragColor = vec4(0.02, 0.025, 0.05, 0.5);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilRef: 1,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilZPass: THREE.ReplaceStencilOp,
  });
}
