import * as THREE from "three";
import type { CarId } from "../content/cars";
import type { FrontId, ModuleId, TrapId } from "../content/weapons";
import { buildCar, type CarModels, repaint } from "./carModel";
import type { CarLook } from "./carFleet";
import { shapeOf } from "./carShapes";
import { buildLivery, vertexPaint } from "./livery";
import type { PortMaterials } from "./materials";
import { PORT_COLORS, PortKit } from "./portKit";
import { Model, type Tint, type V3 } from "./shapes";

/** Что показывает камера: машину целиком, оружие на крыше или задний модуль. */
export type GarageShot = "home" | "car" | "front" | "rear";

interface Shot {
  /** Поворот машины, радианы. 0 — нос от камеры. */
  yaw: number;
  /** Точка, на которую смотрит камера. */
  look: V3;
  /** Половины размеров того, что должно поместиться в свободную часть экрана, метры. */
  half: readonly [number, number];
  /** Наклон камеры вниз, радианы. */
  pitch: number;
}

const SHOTS: Record<GarageShot, Shot> = {
  home: { yaw: 2.5, look: [0, 1.5, 0], half: [3, 2.05], pitch: 0.13 },
  car: { yaw: 2.44, look: [0, 1.34, 0], half: [2.75, 1.86], pitch: 0.17 },
  front: { yaw: 2.3, look: [0, 1.55, 0], half: [2.1, 1.35], pitch: 0.24 },
  rear: { yaw: 0.66, look: [0, 1.3, 0], half: [2.75, 1.84], pitch: 0.22 },
};

/** Одно шасси в гараже: собирается, когда игрок впервые на него посмотрел. */
interface Rig {
  models: CarModels;
  group: THREE.Group;
  body: THREE.Mesh;
  fronts: Record<FrontId, THREE.Mesh>;
  traps: Record<TrapId, THREE.Mesh>;
  material: THREE.MeshStandardMaterial;
  /** Заводская раскраска: командная рисуется под выбранный цвет и меняется. */
  factory: THREE.Texture;
}

const FOV = 36;
const EASE = 4.2;
const WALL_Z = -6.4;
const LEFT_X = -9;
const HEIGHT = 6.4;
/** Проём ворот на причал. */
const GATE = { from: 2.3, to: 10.5, height: 5.4 };

const TEAL = 0x2c636b;
const TEAL_DARK = 0x1f454d;
const TEAL_LIGHT = 0x417e84;
const YELLOW = 0xf2b01c;

/** Гараж: машина крупно, верстак, ворота на причал. Отдельная сцена на том же canvas. */
export class GarageView {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.3, 400);
  /** Карту теней нужно пересчитать: машина повернулась или сменила модуль. */
  shadowsDirty = true;
  private readonly car = new THREE.Group();
  private readonly rigs = new Map<CarId, Rig>();
  private readonly time: { value: number };
  private shot: GarageShot = "home";
  private yaw = SHOTS.home.yaw;
  private look = new THREE.Vector3(...SHOTS.home.look);
  private half = new THREE.Vector2(...SHOTS.home.half);
  private pitch = SHOTS.home.pitch;
  /** Насколько игрок довернул машину пальцем. */
  private dragged = 0;
  private spin = 0;
  private dressed: CarLook = { car: "", design: "factory", color: 0, front: "rocket", trap: "oil" };
  /** Модуль, который сейчас опускается на место. */
  private fresh: ModuleId | null = null;
  /** Секунды с установки модуля. */
  private fitted = 1;
  private size = { w: 1, h: 1, right: 0, bottom: 0 };

  constructor(renderer: THREE.WebGLRenderer, port: PortMaterials) {
    const { scene } = this;
    const { atlas } = port;
    scene.background = new THREE.Color(0x9fd0e8);
    scene.environment = studio(renderer);
    scene.environmentIntensity = 0.75;

    scene.add(new THREE.HemisphereLight(0xe6f0ff, 0x8a6e50, 1.1));
    const sun = new THREE.DirectionalLight(0xffe0ae, 3.3);
    sun.position.set(-7.5, 11, 5.5);
    sun.target.position.set(0, 0, -0.5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 8, bottom: -8, near: 0.5, far: 34 });
    sun.shadow.normalBias = 0.02;
    sun.shadow.bias = -0.0004;
    scene.add(sun, sun.target);

    const wall = new THREE.MeshStandardMaterial({ map: atlas.texture, vertexColors: true, roughness: 0.72, metalness: 0.05 });
    const kit = new PortKit(atlas);
    this.buildRoom(kit, wall, port.concrete);
    this.buildProps(kit, wall);
    this.buildHarbour(kit, port);
    this.time = port.uniforms.time;
    this.buildSunbeams();
    this.buildRoofFrame();

    scene.add(this.car);
  }

  private rig(id: CarId): Rig {
    const known = this.rigs.get(id);
    if (known) return known;
    const livery = buildLivery(1024, false, { car: id, design: "factory", color: 0xffffff });
    const models = buildCar(livery, "garage", id);
    const material = new THREE.MeshStandardMaterial({ map: livery.texture, vertexColors: true, roughness: 0.46, metalness: 0.12 });
    const group = new THREE.Group();
    const add = (g: THREE.BufferGeometry): THREE.Mesh => {
      const mesh = new THREE.Mesh(g, material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
      return mesh;
    };
    const { fronts, traps } = models;
    const { wheel } = shapeOf(id);
    const tyre = models.wheel.build();
    for (const z of [-1, 1]) {
      for (const x of [-1, 1]) {
        const mesh = add(tyre);
        mesh.position.set(x * wheel.x, wheel.radius, z * wheel.z);
        // Передние чуть вывернуты: видно диск и резину.
        mesh.rotation.y = (x < 0 ? Math.PI : 0) + (z < 0 ? -0.3 : 0);
      }
    }
    const rig: Rig = {
      models,
      group,
      material,
      factory: livery.texture,
      body: add(models.body.build()),
      fronts: { rocket: add(fronts.rocket.build()), shotgun: add(fronts.shotgun.build()) },
      traps: { oil: add(traps.oil.build()), mine: add(traps.mine.build()) },
    };
    this.car.add(group);
    this.rigs.set(id, rig);
    return rig;
  }

  /** Показать машину: шасси, цвет, рисунок и оба модуля. */
  setCar(look: CarLook): void {
    const was = this.dressed;
    const same = (Object.keys(look) as (keyof CarLook)[]).every((k) => look[k] === was[k]);
    if (same) return;
    const rig = this.rig(look.car);
    for (const r of this.rigs.values()) r.group.visible = r === rig;
    const { color } = rig.body.geometry.attributes;
    (color as THREE.BufferAttribute).copyArray(repaint(rig.models.body, vertexPaint(look)));
    color.needsUpdate = true;

    const { material, factory } = rig;
    if (material.map !== factory) material.map?.dispose();
    material.map = look.design === "factory" ? factory : buildLivery(1024, false, look).texture;

    if (was.car === look.car) {
      if (was.front !== look.front) this.drop(look.front);
      if (was.trap !== look.trap) this.drop(look.trap);
    }
    for (const id of ["rocket", "shotgun"] as const) rig.fronts[id].visible = id === look.front;
    for (const id of ["oil", "mine"] as const) rig.traps[id].visible = id === look.trap;
    this.dressed = { ...look };
    this.shadowsDirty = true;
  }

  /** Модуль сменился: пусть встанет на место на глазах. */
  private drop(id: ModuleId): void {
    this.settle();
    this.fresh = id;
    this.fitted = 0;
  }

  private settle(): void {
    for (const { fronts, traps } of this.rigs.values()) for (const m of [...Object.values(fronts), ...Object.values(traps)]) m.position.y = 0;
  }

  show(shot: GarageShot): void {
    if (shot === this.shot) return;
    this.shot = shot;
    // Доворот пальцем относится к прежнему ракурсу: дальше едем от него плавно.
    this.yaw += this.dragged;
    this.dragged = 0;
    this.spin = 0;
  }

  /** Сколько метров должно поместиться в кадр с машиной, которая сейчас на подиуме. */
  private frame({ half }: Shot): THREE.Vector2 {
    return new THREE.Vector2(...half).multiplyScalar(shapeOf(this.dressed.car).room ?? 1);
  }

  /** Сразу встать в нужный ракурс, без перелёта. */
  snap(): void {
    const s = SHOTS[this.shot];
    this.yaw = s.yaw;
    this.dragged = 0;
    this.look.set(...s.look);
    this.half.copy(this.frame(s));
    this.pitch = s.pitch;
    this.shadowsDirty = true;
  }

  /** Повернуть машину пальцем или мышью, пиксели. */
  drag(dx: number): void {
    this.dragged += dx * 0.008;
    this.spin = dx * 0.008;
    this.shadowsDirty = true;
  }

  /** Размер экрана и сколько пикселей справа и снизу занимают панели. */
  resize(w: number, h: number, right: number, bottom: number): void {
    this.size = { w, h, right, bottom };
  }

  update(frameSeconds: number): void {
    const s = SHOTS[this.shot];
    const k = 1 - Math.exp(-EASE * frameSeconds);
    const turn = Math.atan2(Math.sin(s.yaw - this.yaw), Math.cos(s.yaw - this.yaw));
    if (Math.abs(turn) > 0.0005) this.shadowsDirty = true;
    this.yaw += turn * k;
    this.look.lerp(new THREE.Vector3(...s.look), k);
    this.half.lerp(this.frame(s), k);
    this.pitch += (s.pitch - this.pitch) * k;
    // Инерция после отпускания пальца.
    if (Math.abs(this.spin) > 0.0004) {
      this.spin *= Math.exp(-6 * frameSeconds);
      this.dragged += this.spin;
      this.shadowsDirty = true;
    }
    this.car.rotation.y = this.yaw + this.dragged;

    // Модуль опускается на место и чуть пружинит.
    if (this.fresh && this.fitted < 1) {
      this.fitted = Math.min(1, this.fitted + frameSeconds * 2.6);
      const t = this.fitted;
      const { fronts, traps } = this.rig(this.dressed.car);
      const mesh = { ...fronts, ...traps }[this.fresh];
      mesh.position.y = (1 - t) ** 2 * 0.9 + Math.sin(t * Math.PI * 2.5) * 0.05 * (1 - t);
      this.shadowsDirty = true;
    }
    this.time.value += frameSeconds;
    this.place();
  }

  /** Камера отъезжает ровно настолько, чтобы машина поместилась в свободную часть экрана. */
  private place(): void {
    const { camera, look, pitch } = this;
    const { w, h, right, bottom } = this.size;
    const freeW = Math.max(120, w - right);
    const freeH = Math.max(120, h - bottom);
    const perPixel = Math.max((this.half.x * 2) / freeW, (this.half.y * 2) / freeH);
    const distance = (perPixel * h) / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    camera.aspect = w / h;
    camera.position.set(look.x, look.y + Math.sin(pitch) * distance, look.z + Math.cos(pitch) * distance);
    camera.lookAt(look);
    camera.setViewOffset(w, h, right / 2, bottom / 2, w, h);
    camera.updateMatrixWorld();
  }

  private mesh(model: Model, material: THREE.Material, casts = true): THREE.Mesh {
    const mesh = new THREE.Mesh(model.build(), material);
    mesh.castShadow = casts;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  private buildRoom(kit: PortKit, material: THREE.Material, concrete: THREE.Texture): void {
    const floorMap = concrete.clone();
    floorMap.repeat.set(2.1, 2.1);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(26, 26).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: floorMap, color: 0x93806e, roughness: 0.66, metalness: 0.06 }),
    );
    floor.position.set(1, 0, 3);
    floor.receiveShadow = true;
    this.scene.add(floor);

    const room = kit.model();
    const panel = (x0: number, x1: number, y0: number, y1: number, tint: Tint) =>
      room.quad([x0, y0, WALL_Z], [x1, y0, WALL_Z], [x1, y1, WALL_Z], [x0, y1, WALL_Z], tint);
    // Задняя стена: панели, ригели и колонны, ворота справа.
    const step = 1.88;
    for (let x = LEFT_X; x < GATE.from - 0.1; x += step) {
      const to = Math.min(GATE.from, x + step);
      panel(x, to, 0, 1.15, TEAL_DARK);
      panel(x, to, 1.15, 3.7, TEAL);
      panel(x, to, 5.5, HEIGHT + 1, TEAL);
      room.box(0.14, HEIGHT, 0.18, TEAL_LIGHT, [x, HEIGHT / 2, WALL_Z + 0.09], 0.03);
      // Окно из шести стёкол.
      for (let i = 0; i < 3; i++) {
        for (const y of [3.85, 4.65]) {
          const w = (to - x - 0.32) / 3;
          room.box(w - 0.07, 0.72, 0.04, [1.6, 1.95, 2.2], [x + 0.16 + w * (i + 0.5), y + 0.36, WALL_Z - 0.02]);
        }
      }
    }
    panel(LEFT_X, GATE.from, 3.7, 3.8, TEAL_DARK);
    for (const y of [1.15, 3.7, 5.5]) room.box(GATE.from - LEFT_X, 0.16, 0.22, TEAL_LIGHT, [(LEFT_X + GATE.from) / 2, y, WALL_Z + 0.1], 0.03);
    // Рама ворот с косыми полосами.
    const { hazard } = kit.atlas;
    const faces = { front: hazard, back: hazard, left: hazard, right: hazard };
    for (const x of [GATE.from, GATE.to]) {
      room.box(0.6, GATE.height + 0.6, 0.7, 0xffffff, [x, GATE.height / 2, WALL_Z + 0.1], 0.05, { back: turned(hazard), left: turned(hazard), right: turned(hazard), front: turned(hazard) });
    }
    room.box(GATE.to - GATE.from + 0.9, 0.7, 0.8, 0xffffff, [(GATE.from + GATE.to) / 2, GATE.height + 0.1, WALL_Z + 0.1], 0.05, faces);
    panel(GATE.from, 14, GATE.height + 0.4, HEIGHT + 1, TEAL);
    panel(GATE.to, 14, 0, GATE.height + 1, TEAL);
    // Левая стена.
    for (let z = WALL_Z; z < 8; z += 2.4) {
      room.quad([LEFT_X, 0, z + 2.4], [LEFT_X, 0, z], [LEFT_X, 1.15, z], [LEFT_X, 1.15, z + 2.4], TEAL_DARK);
      room.quad([LEFT_X, 1.15, z + 2.4], [LEFT_X, 1.15, z], [LEFT_X, HEIGHT + 1, z], [LEFT_X, HEIGHT + 1, z + 2.4], TEAL);
      room.box(0.2, HEIGHT, 0.16, TEAL_LIGHT, [LEFT_X + 0.1, HEIGHT / 2, z], 0.03);
    }
    // Фермы под крышей.
    for (const z of [-4.6, -2.4]) {
      room.beam([LEFT_X, HEIGHT - 0.4, z], [14, HEIGHT - 0.4, z], 0.2, 0.26, TEAL_DARK);
      room.beam([LEFT_X, HEIGHT + 0.4, z], [14, HEIGHT + 0.4, z], 0.2, 0.26, TEAL_DARK);
      for (let x = LEFT_X; x < 14; x += 1.6) room.beam([x, HEIGHT - 0.4, z], [x + 0.8, HEIGHT + 0.4, z], 0.1, 0.1, TEAL_DARK).beam([x + 0.8, HEIGHT + 0.4, z], [x + 1.6, HEIGHT - 0.4, z], 0.1, 0.1, TEAL_DARK);
    }
    this.mesh(room, material, false);
    this.scene.add(this.emblem());

    // Разметка места, решётки стоков и направляющие.
    const marks = kit.model();
    const { steel, dark } = PORT_COLORS;
    for (const x of [-2.1, 2.1]) {
      marks.box(0.16, 0.05, 10.5, YELLOW, [x, 0.025, 0.4], 0.015);
      marks.box(0.5, 0.02, 10.5, 0x5a4f45, [x * 1.24, 0.01, 0.4]);
      for (let z = -4; z < 5.4; z += 2.2) {
        marks.box(0.42, 0.03, 1.2, dark, [x * 1.24, 0.02, z]);
        for (let i = 0; i < 6; i++) marks.box(0.36, 0.035, 0.06, steel, [x * 1.24, 0.022, z - 0.5 + i * 0.2]);
      }
    }
    for (let i = 0; i < 9; i++) marks.box(0.5, 0.012, 0.16, YELLOW, [-6.6 + i * 1.6, 0.008, 5.2]);
    this.mesh(marks, material, false);
  }

  private buildProps(kit: PortKit, material: THREE.Material): void {
    const m = kit.model();
    const { dark, steel, concrete } = PORT_COLORS;
    // Верстак с ящиками у задней стены.
    const bench: V3 = [-5.3, 0, WALL_Z + 0.75];
    m.box(3, 1.15, 0.95, 0x4a6f7c, [bench[0], 0.62, bench[2]], 0.04);
    for (let c = 0; c < 2; c++) {
      for (let r = 0; r < 4; r++) {
        const x = bench[0] - 0.72 + c * 1.44;
        const y = 0.24 + r * 0.26;
        m.box(1.34, 0.22, 0.04, 0x5b8492, [x, y, bench[2] + 0.49], 0.012).box(0.7, 0.03, 0.05, 0xc9d2d6, [x, y + 0.05, bench[2] + 0.53]);
      }
    }
    m.box(3.16, 0.09, 1.08, 0x2f3338, [bench[0], 1.24, bench[2]], 0.02);
    m.box(0.72, 0.3, 0.36, 0xc23a26, [bench[0] - 0.75, 1.44, bench[2]], 0.03).box(0.4, 0.05, 0.06, dark, [bench[0] - 0.75, 1.63, bench[2]], 0.01);
    m.box(0.5, 0.34, 0.3, YELLOW, [bench[0] + 0.7, 1.45, bench[2] - 0.1], 0.04);
    // Щит с ключами.
    m.box(2.9, 1.5, 0.06, 0x2b4a52, [bench[0], 2.3, WALL_Z + 0.16], 0.02);
    for (let i = 0; i < 6; i++) {
      const x = bench[0] - 1.15 + i * 0.44;
      const l = 0.95 - i * 0.1;
      m.box(0.07, l, 0.05, 0xb9c2c8, [x, 2.86 - l / 2, WALL_Z + 0.23], 0.01);
      for (const y of [2.86, 2.86 - l]) m.cylinder(0.1, 0.1, 0.05, 8, 0xb9c2c8, [x, y, WALL_Z + 0.23], "z", false);
    }
    // Бочки, шины, колонна.
    const barrel = (x: number, z: number, tint: Tint) => {
      m.cylinder(0.42, 0.42, 1.2, 16, tint, [x, 0.6, z]).cylinder(0.36, 0.36, 0.02, 16, dark, [x, 1.21, z]);
      for (const y of [0.05, 0.42, 0.8, 1.17]) m.cylinder(0.445, 0.445, 0.05, 16, tint, [x, y, z]);
    };
    barrel(-3.15, WALL_Z + 0.75, 0x31566f);
    barrel(-2.15, WALL_Z + 0.75, YELLOW);
    barrel(-2.7, WALL_Z + 1.6, 0x31566f);
    for (let i = 0; i < 4; i++) {
      m.cylinder(0.5, 0.5, 0.3, 18, 0x202226, [1.35, 0.16 + i * 0.31, WALL_Z + 0.95]).cylinder(0.27, 0.27, 0.31, 14, 0x0c0d0f, [1.35, 0.165 + i * 0.31, WALL_Z + 0.95]);
    }
    const { hazard, crate } = kit.atlas;
    const pole = turned(hazard);
    m.box(0.5, 3, 0.5, 0xffffff, [-1, 1.5, WALL_Z + 0.6], 0.03, { back: pole, left: pole, right: pole, front: pole });
    m.box(0.8, 0.3, 0.8, concrete, [-1, 0.15, WALL_Z + 0.6], 0.05);
    const wood = { top: crate, back: crate, left: crate, right: crate, front: crate };
    m.box(1.15, 1.15, 1.15, 0xffffff, [4.7, 0.58, 1.6], 0, wood);
    m.box(0.95, 0.95, 0.95, 0xffffff, [5.9, 0.48, 1], 0, wood);
    m.box(0.8, 0.8, 0.8, 0xffffff, [4.8, 1.55, 1.5], 0, wood);
    m.box(1.2, 1.2, 1.2, 0xffffff, [-7.7, 0.6, -1.4], 0, wood);
    // Домкрат и шланг на полу.
    m.box(1.3, 0.12, 0.36, 0xc23a26, [-4.3, 0.16, -1.6], 0.03).beam([-3.8, 0.2, -1.6], [-3.1, 0.95, -1.9], 0.05, 0.05, steel);
    for (const x of [-4.8, -3.85]) for (const z of [-1.78, -1.42]) m.cylinder(0.08, 0.08, 0.06, 8, dark, [x, 0.08, z], "z");
    m.pipe([[-6, 1.2, WALL_Z + 1.3], [-5.6, 0.1, WALL_Z + 1.9], [-4.9, 0.05, -3.2], [-5.4, 0.05, -2.4], [-4.6, 0.05, -2]], 0.04, 6, 0xd23a22, 30);
    this.mesh(m, material);
  }

  /** За воротами: причал, вода, кран и контейнеровоз. */
  private buildHarbour(kit: PortKit, port: PortMaterials): void {
    const lit = new THREE.MeshLambertMaterial({ map: port.atlas.texture, vertexColors: true });
    const m = kit.model();
    const at = (x: number, y: number, z: number, angle: number) => new THREE.Matrix4().makeRotationY(angle).setPosition(x, y, z);
    m.box(60, 0.3, 13, 0xcbbda8, [14, -0.16, WALL_Z - 6.4], 0, { top: null });
    m.quad([-14, -0.01, WALL_Z], [44, -0.01, WALL_Z], [44, -0.01, WALL_Z - 13], [-14, -0.01, WALL_Z - 13], 0xcbbda8);
    for (const x of [2.5, 7, 11.5, 16]) m.merge(kit.bollard(), at(x, 0, WALL_Z - 12, 0));
    m.box(40, 0.3, 0.4, YELLOW, [14, 0.12, WALL_Z - 12.7], 0.05);
    m.merge(kit.ship(96, 17, 0x27496b, 5), at(34, -1.8, WALL_Z - 58, -0.32));
    m.merge(kit.quayCrane(26, 3, 15), at(8, -0.6, WALL_Z - 38, -0.4));
    m.merge(kit.lighthouse(), at(26, -1.8, WALL_Z - 112, 0));
    this.mesh(m, lit, false).receiveShadow = false;

    const water = new THREE.Mesh(new THREE.PlaneGeometry(420, 260).rotateX(-Math.PI / 2), port.water);
    water.position.set(0, -1.8, WALL_Z - 143);
    this.scene.add(water);
    // Небо светлеет к горизонту, пара облаков.
    const sky = new THREE.Mesh(
      new THREE.PlaneGeometry(520, 150),
      new THREE.ShaderMaterial({
        vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          float puff(vec2 p, vec2 c, vec2 r) { return 1.0 - smoothstep(0.5, 1.0, length((p - c) / r)); }
          void main() {
            vec3 c = mix(vec3(0.72, 0.89, 0.96), vec3(0.25, 0.6, 0.86), smoothstep(0.02, 0.5, vUv.y));
            vec2 p = vec2(vUv.x * 3.4, vUv.y);
            float k = 0.0;
            for (int i = 0; i < 5; i++) {
              float f = float(i);
              k = max(k, puff(p, vec2(1.95 + f * 0.05, 0.2 + sin(f * 2.1) * 0.015), vec2(0.07, 0.045)));
              k = max(k, puff(p, vec2(2.32 + f * 0.06, 0.29 + sin(f * 1.7) * 0.02), vec2(0.08, 0.05)));
            }
            gl_FragColor = vec4(mix(c, vec3(1.0), k * 0.85), 1.0);
          }`,
        depthWrite: false,
      }),
    );
    sky.position.set(0, 40, WALL_Z - 270);
    this.scene.add(sky);
  }

  /** Лучи из окон: полупрозрачные полосы. */
  private buildSunbeams(): void {
    const pos: number[] = [];
    const color: number[] = [];
    const add = (x: number, w: number, z: number) => {
      const top = [x, HEIGHT + 0.3];
      const low = [x + 4.6, 0];
      const p = [[top[0], top[1], z], [top[0] + w, top[1], z], [low[0] + w * 1.5, low[1], z + 1.4], [low[0], low[1], z + 1.4]];
      for (const i of [0, 3, 2, 0, 2, 1]) {
        pos.push(...p[i]);
        const a = i < 2 ? 0.13 : 0;
        color.push(a, a * 0.86, a * 0.6);
      }
    };
    for (const [x, w, z] of [[-7.6, 1.1, -4.6], [-5.4, 0.9, -4.4], [-3.4, 1.2, -4.8], [-1.2, 0.8, -4.5]]) add(x, w, z);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
    const beams = new THREE.Mesh(
      g,
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.scene.add(beams);
  }

  /** Переплёт стеклянной крыши: самого его не видно, только узор света на полу. */
  private buildRoofFrame(): void {
    const m = new Model({ u0: 0, v0: 0, u1: 1, v1: 1 });
    const y = 7.4;
    const at = (x: number, z: number, w: number, d: number) => m.box(w, 0.1, d, 0, [x - 5, y, z + 3.4]);
    for (let x = -9; x <= 12; x += 1.5) at(x, 0, Math.round(x / 1.5) % 3 === 0 ? 0.9 : 0.16, 22);
    for (let z = -9; z <= 9; z += 1.8) at(1.5, z, 24, 0.18);
    at(-8, 0, 3.4, 22);
    const mesh = new THREE.Mesh(m.build(), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    mesh.castShadow = true;
    this.scene.add(mesh);
  }

  /** Шершень на стене: свой рисунок из простых фигур. */
  private emblem(): THREE.Mesh {
    const shapes: THREE.Shape[] = [];
    const poly = (pts: readonly (readonly [number, number])[]) => shapes.push(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))));
    // Голова, грудь и брюшко из четырёх сужающихся сегментов.
    poly([[0.5, 0.62], [0.86, 0.72], [1.02, 0.5], [0.9, 0.26], [0.58, 0.24], [0.42, 0.42]]);
    poly([[0.36, 0.46], [0.5, 0.2], [0.34, -0.06], [0, -0.02], [-0.1, 0.26], [0.08, 0.5]]);
    let x = -0.1;
    let y = -0.02;
    for (let i = 0; i < 4; i++) {
      const w = 0.34 - i * 0.07;
      const dx = -0.2;
      const dy = -0.24;
      const nx = 0.77 * w;
      const ny = -0.64 * w;
      poly([[x + nx, y + ny], [x - nx, y - ny], [x - nx * 0.86 + dx * 0.72, y - ny * 0.86 + dy * 0.72], [x + nx * 0.86 + dx * 0.72, y + ny * 0.86 + dy * 0.72]]);
      x += dx;
      y += dy;
    }
    poly([[x + 0.06, y + 0.02], [x - 0.05, y + 0.1], [x - 0.24, y - 0.26]]);
    // Крылья и усы.
    poly([[0.1, 0.56], [-0.02, 0.4], [-1.05, 0.86], [-1.22, 1.16], [-0.8, 1.2]]);
    poly([[-0.1, 0.34], [-0.16, 0.18], [-1, 0.3], [-1.2, 0.52], [-0.86, 0.6]]);
    poly([[0.8, 0.74], [0.88, 0.72], [1.24, 1.06], [1.18, 1.1]]);
    poly([[0.96, 0.62], [1.02, 0.56], [1.44, 0.74], [1.4, 0.8]]);
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shapes), new THREE.MeshStandardMaterial({ color: 0x8fa9ab, roughness: 0.85, side: THREE.DoubleSide }));
    mesh.position.set(0.62, 2.55, WALL_Z + 0.2);
    mesh.scale.setScalar(0.8);
    return mesh;
  }
}

/** Клетка атласа, повёрнутая на четверть: полосы на вертикальных деталях. */
function turned(r: { u0: number; v0: number; u1: number; v1: number }) {
  const k = (r.u1 - r.u0) * 0.16;
  return { u0: r.u0, u1: r.u0 + k, v0: r.v0, v1: r.v1 };
}

/** Окружение для отражений: тёплый потолок, синий проём, светлые окна. */
function studio(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number, power = 1, side: THREE.Side = THREE.FrontSide) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side }));
    mesh.position.set(x, y, z);
    scene.add(mesh);
  };
  add(24, 12, 24, 0, 4, 0, 0x4d5a5c, 1, THREE.BackSide);
  add(20, 0.2, 20, 0, -1, 0, 0x6e5c4a);
  add(10, 0.2, 6, -3, 9, 3, 0xfff0d2, 5);
  add(0.2, 5, 9, 11, 4, -4, 0x9fd4ee, 3);
  add(9, 1.6, 0.2, -4, 6, -11, 0xcfeaff, 4);
  add(0.2, 2, 8, -11, 5, 2, 0xffe6bd, 3);
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0.03);
  generator.dispose();
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
  return target.texture;
}
