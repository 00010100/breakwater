import * as THREE from "three";
import { type CarId, carOf } from "../content/cars";
import type { FrontId, TrapId } from "../content/weapons";
import { buildCar, type CarModels, paintedOf, repaint } from "./carModel";
import { shapeOf, type WheelShape } from "./carShapes";
import { type Harm, Wounds } from "./damage";
import { ITEM_TINT } from "./itemArt";
import { buildLivery, type Livery, type LiveryStyle, vertexPaint } from "./livery";
import type { Model } from "./shapes";

/** Видимый угол передних колёс при полном руле. */
const WHEEL_ANGLE = 0.45;
export const GHOST_OPACITY = 0.42;
/** Ширина каймы вокруг машины, метры: сверху и издалека шире, а в виде сзади широкая закрыла бы дорогу красным щитом. */
const RIM = { far: 0.24, near: 0.08 };
/** Мигание контура под защитой, раз в секунду. */
const BLINK_RATE = 7;
/** Крен и клевок кузова: радиан на м/с² и предел. */
const LEAN = { roll: 0.006, pitch: 0.005, limit: 0.075, rate: 9 };

/** Как нарисовать машину в этом кадре. */
export interface CarPose {
  x: number;
  y: number;
  heading: number;
  steer: number;
  /** Скорость в мировых координатах, м/с. */
  vx: number;
  vy: number;
  /** Полупрозрачная машина проходит сквозь остальных. */
  ghost: boolean;
  /** Насколько видно полупрозрачную машину, 0–1. По умолчанию целиком. */
  shown?: number;
  /** Сколько секунд защиты осталось. */
  immune: number;
  breached: boolean;
  /** Сколько ещё секунд держится щит. */
  shield: number;
  /** Сколько секунд ещё длится «Шаленство». */
  frenzy: number;
  /** Сколько секунд ещё держит ЭМИ: вокруг машины мерцает контур. */
  shock: number;
  /** Насколько она побита. */
  harm: Harm;
}

/** Машина, с которой ничего не происходит. */
export const CALM_POSE = { immune: 0, breached: false, shield: 0, frenzy: 0, shock: 0, harm: 0 } as const;

/** Из чего собрана машина в этом заезде. */
export interface CarLook extends LiveryStyle {
  front: FrontId;
  trap: TrapId;
}

/** Общее для всех машин одного шасси: модель, раскраска, колёса и тени одним вызовом на всех. */
interface Kind {
  id: CarId;
  models: CarModels;
  wheel: WheelShape;
  wheels: THREE.InstancedMesh;
  ghostWheels: THREE.InstancedMesh;
  shadows: THREE.InstancedMesh;
  used: { solid: number; faint: number; shaded: number };
}

interface Body {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  outline: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  look: CarLook | null;
  kind: Kind | null;
  wounds: Wounds;
  spin: number;
  vx: number;
  vy: number;
  roll: number;
  pitch: number;
}

const sameLook = (a: CarLook | null, b: CarLook): boolean =>
  a !== null && a.car === b.car && a.design === b.design && a.color === b.color && a.front === b.front && a.trap === b.trap;

/**
 * Машины заезда. Кузов с оружием — один вызов на машину, колёса и тени — по
 * одному на шасси. Модели собираются один раз, кузов пересобирается, только
 * когда у машины сменились модуль или цвет.
 */
export class CarFleet {
  readonly group = new THREE.Group();
  /** Камера стоит низко за машиной. */
  near = false;
  private readonly kinds = new Map<CarId, Kind>();
  private readonly liveries = new Map<CarId, Livery>();
  private readonly bodies: Body[];
  private readonly count: number;
  private readonly shadow: THREE.Material;
  private readonly m = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly euler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly q = new THREE.Quaternion();
  private readonly at = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  /** sun — направление на солнце: тени ложатся от него. */
  constructor(count: number, sun: THREE.Vector3) {
    this.count = count;
    this.shadow = shadowMaterial(sun);
    this.bodies = Array.from({ length: count }, () => {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }));
      mesh.receiveShadow = true;
      // Силуэт больше кузова рисуется до машин и не пишет глубину: от него
      // остаётся только кайма вокруг кузова.
      const outline = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ depthWrite: false }));
      outline.visible = false;
      outline.renderOrder = 1;
      mesh.renderOrder = 2;
      this.group.add(mesh, outline);
      return { mesh, outline, look: null, kind: null, wounds: new Wounds(), spin: 0, vx: 0, vy: 0, roll: 0, pitch: 0 };
    });
  }

  private livery(car: CarId): Livery {
    let found = this.liveries.get(car);
    if (!found) this.liveries.set(car, (found = buildLivery(512, true, { car, design: "factory", color: 0xffffff })));
    return found;
  }

  private kind(id: CarId): Kind {
    const known = this.kinds.get(id);
    if (known) return known;
    const livery = this.livery(id);
    const models = buildCar(livery, "race", id);
    const map = livery.texture;
    const rubber = new THREE.MeshLambertMaterial({ map, vertexColors: true });
    const faint = new THREE.MeshLambertMaterial({ map, vertexColors: true, transparent: true, opacity: GHOST_OPACITY });
    const tyre = models.wheel.build();
    const batch = (g: THREE.BufferGeometry, material: THREE.Material, limit: number, order: number) => {
      const mesh = new THREE.InstancedMesh(g, material, limit);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = order;
      this.group.add(mesh);
      return mesh;
    };
    const kind: Kind = {
      id,
      models,
      wheel: shapeOf(id).wheel,
      wheels: batch(tyre, rubber, this.count * 4, 2),
      ghostWheels: batch(tyre, faint, this.count * 4, 2),
      shadows: batch(models.shadow, this.shadow, this.count, 4),
      used: { solid: 0, faint: 0, shaded: 0 },
    };
    kind.wheels.receiveShadow = true;
    this.kinds.set(id, kind);
    return kind;
  }

  /** Кто на чём едет. Пересобираются только те машины, у которых что-то сменилось. */
  setLooks(looks: readonly CarLook[]): void {
    looks.forEach((look, i) => {
      const body = this.bodies[i];
      if (sameLook(body.look, look)) return;
      const kind = this.kind(look.car);
      const { models } = kind;
      const { mesh, outline } = body;
      mesh.geometry.dispose();
      const parts = [models.body, models.fronts[look.front], models.traps[look.trap]];
      mesh.geometry = joined(parts, repaint(models.body, vertexPaint(look)));
      const array = (name: string) => mesh.geometry.attributes[name].array as Float32Array;
      const rear = (parts[0].pos.length + parts[1].pos.length) / 3;
      body.wounds.wear({ position: array("position"), normal: array("normal"), color: array("color"), painted: paintedOf(models.body), loose: [rear, rear + parts[2].pos.length / 3] });
      const shared = this.livery(look.car).texture;
      const { material } = mesh;
      if (material.map !== shared) material.map?.dispose();
      material.map = look.design === "factory" ? shared : buildLivery(512, true, look).texture;
      material.needsUpdate = true;
      outline.geometry = models.shadow;
      body.look = { ...look };
      body.kind = kind;
    });
  }

  /** Новый заезд: кузова ровно, без следов прошлого крена. */
  reset(): void {
    for (const b of this.bodies) Object.assign(b, { vx: 0, vy: 0, roll: 0, pitch: 0 });
  }

  update(poses: readonly CarPose[], frameSeconds: number): void {
    for (const { used } of this.kinds.values()) Object.assign(used, { solid: 0, faint: 0, shaded: 0 });
    for (const { mesh, outline } of this.bodies.slice(poses.length)) mesh.visible = outline.visible = false;
    poses.forEach((p, i) => {
      const b = this.bodies[i];
      const { mesh, outline, kind } = b;
      if (!kind) return;
      const { wheel, used } = kind;
      const forward = p.vx * Math.sin(p.heading) + p.vy * Math.cos(p.heading);
      this.lean(b, p, frameSeconds);

      const { material } = mesh;
      if (material.transparent !== p.ghost) {
        material.transparent = p.ghost;
        material.needsUpdate = true;
      }
      const shown = p.shown ?? 1;
      material.opacity = p.ghost ? GHOST_OPACITY * shown : 1;
      mesh.visible = shown > 0;
      mesh.position.set(p.x, 0, -p.y);
      mesh.rotation.set(b.pitch, -p.heading, b.roll, "YXZ");

      b.wounds.show(p.harm, i + 1, mesh.geometry);

      // ЭМИ мерцает рвано, защита после пробоя мигает ровно.
      const shocked = p.shock > 0 && Math.sin(p.shock * 61) + Math.sin(p.shock * 37) > -0.5;
      // Кайма повторяет целую машину. При пробое модуль на корме отлетел, и вблизи
      // вместо каймы за машиной стояло бы сплошное красное пятно.
      const blinks = p.immune > 0 && (p.immune * BLINK_RATE) % 1 < 0.6 && !(this.near && p.breached);
      outline.visible = shocked || blinks;
      const { width, length } = carOf(kind.id);
      const rim = this.near ? RIM.near : RIM.far;
      outline.scale.set(1 + (2 * rim) / width, 1 + rim / 2, 1 + (2 * rim) / length);
      outline.position.copy(mesh.position).setY(-rim / 4);
      outline.rotation.copy(mesh.rotation);
      outline.material.color.setHex(p.breached ? 0xff3b24 : shocked ? ITEM_TINT.emp : 0xffffff);

      b.spin = (b.spin - (forward * frameSeconds) / wheel.radius) % (Math.PI * 2);
      this.at.set(p.x, 0, -p.y);
      this.m.compose(this.at, this.q.setFromEuler(this.euler.set(0, -p.heading, 0)), this.one);
      if (!p.ghost) kind.shadows.setMatrixAt(used.shaded++, this.m);
      if (shown < 0.5) return;
      const batch = p.ghost ? kind.ghostWheels : kind.wheels;
      for (const z of [-1, 1]) {
        for (const x of [-1, 1]) {
          const turn = z < 0 ? -p.steer * WHEEL_ANGLE : 0;
          // Левые колёса развёрнуты диском наружу, крутятся в ту же сторону.
          this.euler.set(x > 0 ? b.spin : -b.spin, turn + (x > 0 ? 0 : Math.PI), 0);
          this.at.set(x * wheel.x, wheel.radius, z * wheel.z);
          this.local.compose(this.at, this.q.setFromEuler(this.euler), this.one).premultiply(this.m);
          batch.setMatrixAt(p.ghost ? used.faint++ : used.solid++, this.local);
        }
      }
    });
    for (const { wheels, ghostWheels, shadows, used } of this.kinds.values()) {
      for (const [mesh, n] of [[wheels, used.solid], [ghostWheels, used.faint], [shadows, used.shaded]] as const) {
        mesh.count = n;
        mesh.visible = n > 0;
        mesh.instanceMatrix.needsUpdate = true;
      }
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

/** Склеить детали машины в одну геометрию. Цвета первой уже посчитаны. */
function joined(parts: readonly Model[], paint: Float32Array): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const collect = (name: string, size: number, pick: (m: Model) => ArrayLike<number>) => {
    const lists = parts.map(pick);
    const data = new Float32Array(lists.reduce((n, l) => n + l.length, 0));
    let at = 0;
    for (const l of lists) {
      data.set(l, at);
      at += l.length;
    }
    g.setAttribute(name, new THREE.BufferAttribute(data, size));
  };
  collect("position", 3, (m) => m.pos);
  collect("normal", 3, (m) => m.normal);
  collect("uv", 2, (m) => m.uv);
  collect("color", 3, (m) => (m === parts[0] ? paint : m.color));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.1, 0), 3.2);
  return g;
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
