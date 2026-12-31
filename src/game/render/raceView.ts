import * as THREE from "three";
import type { CarId } from "../content/cars";
import type { LiveryId } from "../content/paints";
import type { RaceLike } from "../match";
import { FADE_SECONDS, type Racer } from "../sim/racer";
import type { CarState, WorldEvent } from "../sim/types";
import { FLOOR } from "../sim/relief";
import { footingOf, pathOf, type Track } from "../sim/track";
import { type CameraMode, CameraRig, type Guard } from "./camera";
import { CALM_POSE, CarFleet, type CarLook, type CarPose, GHOST_OPACITY } from "./carFleet";
import { CombatMesh } from "./combatMesh";
import { CrateMesh } from "./crateMesh";
import { harmOf } from "./damage";
import { DebugOverlay } from "./debug";
import { DriveEffects } from "./driveEffects";
import type { PortMaterials } from "./materials";
import { Particles, SkidMarks } from "./particles";
import { roadAt } from "./roadFollow";
import { Shells } from "./shells";
import { MOODS, Sky } from "./sky";
import { cameraSubject, levelAhead } from "./subject";
import type { World } from "./world";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/** Откуда светит солнце, от середины трассы. */
const SUN = new THREE.Vector3(-130, 190, 190);
/** Тени предметов у самого края карты не обрезаем. */
const SHADOW_MARGIN = 45;

/** Машина, которой в симуляции нет: призрак испытания. */
export interface GhostCar {
  car: CarId;
  color: number;
  /** Где он сейчас. null — ещё не выехал или уже финишировал. */
  pose: (Pick<CarState, "x" | "y" | "heading" | "steer" | "vx" | "vy"> & { z?: number }) | null;
}
/** Ближе этого к игроку призрака не видно, а с такого расстояния видно целиком, метры. */
const GHOST_FADE = [2, 6] as const;

/** Вид сзади: соперник между камерой и машиной игрока тает, метры от камеры. */
const REAR_FADE = [3, 7] as const;

/** С такой скорости удар о борт оставляет след, м/с. */
const DENT_SPEED = 11;
/** Выше этого у машин ничего нет, метры. */
const ROOF = 2.3;
/** Низ кузова: под ним уже дорога, метры. */
const SILL = 0.3;
const corner = new THREE.Vector3();

/**
 * Сколько рисовать. full — всё, lean — без обломков, свечения и лишних частиц,
 * simple — ещё и в меньшем разрешении.
 */
export type Detail = "full" | "lean" | "simple";

/** Поправка к месту машины на экране: сетевая гонка прячет в ней рывки. */
export interface Nudge {
  x: number;
  y: number;
  z: number;
  heading: number;
}

/** Подвеска после прыжка: насколько она проседает за каждый м/с падения и предел, метры, и как быстро расправляется, 1/с. */
const SPRING = { give: 0.032, most: 0.2, rate: 9 };
/** Дальность фар, метры. */
const BEAM = 12;
/** Как быстро кузов ложится на новый уклон, 1/с. */
const TILT_RATE = 16;

/**
 * Сцена заезда: окружение трассы, машины, оружие и эффекты. Собирается один
 * раз, при смене трассы меняется только окружение. Свой canvas ей не нужен.
 */
export class RaceView {
  readonly debug = new DebugOverlay();
  readonly scene = new THREE.Scene();
  /** Окружение неподвижно: карта теней считается один раз и после потери контекста. */
  shadowsDirty = true;
  private readonly rig: CameraRig;
  private readonly sky = new Sky();
  private readonly materials: PortMaterials;
  private readonly sun = new THREE.DirectionalLight();
  private readonly fill = new THREE.HemisphereLight();
  private readonly cars: CarFleet;
  private readonly combat: CombatMesh;
  private readonly particles = new Particles(320);
  private readonly skids = new SkidMarks();
  private readonly drive: DriveEffects;
  private readonly crates = new CrateMesh();
  private readonly shells: Shells;
  private world: World | null = null;
  private race!: RaceLike;
  /** Призрак. null — его нет. */
  ghost: GhostCar | null = null;
  /** «Динамічна камера»: кадр расширяется на скорости. */
  dynamic = false;
  private detail: Detail = "full";
  /** Где машины нарисованы в этом кадре. */
  private drawn: CarPose[] = [];

  constructor(cars: number, materials: PortMaterials, mode: CameraMode) {
    this.materials = materials;
    this.rig = new CameraRig(mode);
    const { sun } = this;
    this.scene.add(this.fill);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.normalBias = 0.12;
    sun.shadow.bias = -0.0006;
    this.scene.add(sun, sun.target);

    this.cars = new CarFleet(cars, SUN);
    this.combat = new CombatMesh(this.particles);
    this.drive = new DriveEffects(this.particles, this.skids, (...a) => this.combat.sparks(...a));
    this.shells = new Shells(cars);
    this.scene.add(this.crates.group, this.shells.mesh, this.combat.group, this.skids.group, this.particles.mesh, this.cars.group, this.debug.group);
  }

  /** Показывать этот заезд. Трасса та же, что в load. */
  show(race: RaceLike): void {
    this.race = race;
    this.ghost = null;
    this.drawn = race.sim.racers.map(({ car }) => ({ ...CALM_POSE, ...car, ghost: false }));
    this.combat.track = race.sim.track;
    this.crates.clear();
  }

  /** Поставить другую трассу. Прежнее окружение освобождается. */
  load(track: Track, world: World): void {
    this.world?.dispose();
    this.world = world;
    this.scene.add(world.group);

    const { samples } = track.main;
    const box = new THREE.Box2().setFromPoints(samples.map((p) => new THREE.Vector2(p.x, p.y)));
    const mid = box.getCenter(new THREE.Vector2());
    const reach = box.getSize(new THREE.Vector2()).length() / 2 + SHADOW_MARGIN;
    const { sun } = this;
    sun.target.position.set(mid.x, 0, -mid.y);
    sun.position.copy(sun.target.position).add(SUN);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 620 });
    sun.shadow.camera.updateProjectionMatrix();
    this.shadowsDirty = true;
    this.sky.setTheme(track.def.theme);
    const mood = MOODS[track.def.theme];
    sun.color.setHex(mood.sun);
    sun.intensity = mood.power;
    this.fill.color.setHex(mood.sky);
    this.fill.groundColor.setHex(mood.ground);
    this.fill.intensity = mood.fill;
    this.cars.night = mood.night === true;
    this.showSky();
  }

  /** Справа поверх заезда лежит панель шириной в эту долю экрана. */
  set covered(share: number) {
    this.rig.covered = share;
  }

  /** Где на экране кнопки: машина игрока под них не заходит. */
  set guard(guard: Guard | null) {
    this.rig.guard = guard;
  }

  /** Дистанция вида сзади. На ходу кадр переезжает плавно, moving = false ставит его сразу. */
  setReach(distance: number, moving = true): void {
    this.rig.reach = distance;
    if (!moving && this.race) this.snapCamera();
  }

  /** Держать машину на одном месте экрана или ехать по дороге самому. */
  setTied(on: boolean): void {
    if (this.rig.tied === on) return;
    this.rig.tied = on;
    if (this.race) this.snapCamera();
  }

  setCameraMode(mode: CameraMode): void {
    this.rig.mode = mode;
    this.showSky();
    this.snapCamera();
  }

  /** Витрина в меню: машина игрока на старте этой трассы. */
  set staged(on: boolean) {
    if (this.rig.staged === on) return;
    this.rig.staged = on;
    this.showSky();
  }

  /** Какая часть экрана закрыта панелями меню справа и снизу. */
  framed(right: number, bottom: number): void {
    this.rig.framed(right, bottom);
  }

  private showSky(): void {
    const { horizon } = this.rig;
    this.scene.background = horizon ? this.sky.texture : null;
    this.scene.fog = horizon ? this.sky.fog : null;
    this.cars.near = horizon;
  }

  resize(aspect: number): void {
    this.rig.setAspect(aspect);
  }

  get camera(): THREE.Camera {
    return this.rig.camera;
  }

  /**
   * Первыми уходят обломки, свечение, пыль и лишний дым. Вспышки попаданий,
   * контур щита, прицел и полосы брони остаются всегда.
   */
  setDetail(detail: Detail): void {
    this.detail = detail;
    const full = detail === "full";
    this.particles.budget = full ? 320 : 130;
    this.particles.extras = full;
    this.combat.shards = full;
    this.drive.dust = full;
    this.shells.simple = !full;
  }

  /** Собрать машины этого заезда. Рисунок на кузове есть только у игрока. */
  dress(livery: LiveryId): void {
    const { teams, sim, player } = this.race;
    const looks: CarLook[] = sim.racers.map((racer, i) => ({
      car: racer.def.id,
      color: teams[i].color,
      design: racer === player ? livery : "factory",
      front: racer.fighter.loadout.front.kind,
      trap: racer.fighter.loadout.rear.kind,
    }));
    if (this.ghost) looks.push({ car: this.ghost.car, color: this.ghost.color, design: "factory", front: "rocket", trap: "oil" });
    this.cars.setLooks(looks);
  }

  /** События такта: взрывы и пуски. */
  onEvents(events: readonly WorldEvent[]): void {
    this.combat.onEvents(events);
    this.race.sim.racers.forEach((r, i) => {
      if (r.events.length === 0) return;
      for (const e of r.events) if (e.type === "land") this.drawn[i].squash = Math.min(SPRING.most, e.fall * SPRING.give);
      this.drive.onEvents(this.drawn[i], r.events);
      for (const e of r.events) {
        if (e.type === "touch") this.dent(r, this.race.teams[i].color);
        if (e.type !== "hurt") continue;
        if (e.result === "breach") this.combat.breach(this.drawn[i], this.race.teams[i].color);
        if (e.result !== "blocked") continue;
        this.combat.guarded(this.drawn[i]);
        this.shells.pop(i);
      }
    });
  }

  /** Сильный удар о борт оставляет след до конца заезда. */
  private dent({ car, location }: Racer, color: number): void {
    if (Math.hypot(car.vx, car.vy) < DENT_SPEED) return;
    const path = pathOf(this.race.sim.track, location.path);
    const { tx, ty, halfWidth } = path.at(location.s);
    const side = Math.sign(location.offset) || 1;
    // Стены у развилки идут не по этому пути: там след повис бы в воздухе.
    if (halfWidth - Math.abs(location.offset) > 3) return;
    const at = path.offsetPoint(location.s, side * halfWidth);
    this.combat.dent(at.x, at.y, path.ground(location.s, side * halfWidth).z, Math.atan2(tx, ty), side, color);
  }

  /** Новый заезд: убрать дым и след прошлого, вернуть камеру на старт. */
  reset(): void {
    this.combat.clear();
    this.crates.clear();
    this.shells.clear();
    this.particles.clear();
    this.skids.clear();
    this.drive.clear();
    this.cars.reset();
    this.debug.clear();
    this.snapCamera();
  }

  /** Готовит кадр, интерполируя между предыдущим и текущим тактом. */
  update(prev: readonly CarState[], alpha: number, frameSeconds: number, nudges?: readonly Nudge[]): void {
    const { sim, player, watched = player } = this.race;
    sim.racers.forEach((racer, i) => {
      const a = prev[i];
      const b = racer.car;
      const off = nudges?.[i];
      const x = lerp(a.x, b.x, alpha) + (off?.x ?? 0);
      const y = lerp(a.y, b.y, alpha) + (off?.y ?? 0);
      const heading = lerpAngle(a.heading, b.heading, alpha) + (off?.heading ?? 0);
      const z = lerp(a.z, b.z, alpha) + (off?.z ?? 0);
      if (sim.track.relief) this.settle(racer, this.drawn[i], frameSeconds);
      const { fighter, race } = racer;
      const left = race.finish === null ? 0 : Math.max(1e-3, race.time - race.finish);
      Object.assign(this.drawn[i], {
        x,
        y,
        z,
        air: b.air,
        heading,
        steer: lerp(a.steer, b.steer, alpha),
        vx: lerp(a.vx, b.vx, alpha),
        vy: lerp(a.vy, b.vy, alpha),
        ghost: racer.ghost || left > 0,
        // После финиша машина секунду тает и исчезает.
        shown: Math.min(1, 2 * (1 - left / FADE_SECONDS)),
        immune: left > 0 ? 0 : fighter.immune,
        breached: fighter.breach > 0,
        shield: left > 0 ? 0 : fighter.shield,
        frenzy: left > 0 ? 0 : fighter.frenzy,
        shock: left > 0 ? 0 : fighter.emp,
        harm: harmOf(fighter.armour / fighter.maxArmour, fighter.breach > 0),
      });
      if (racer !== watched) return;
      this.debug.update(b, x, y, heading, z);
      // С простой графикой кадр не дышит, что бы ни стояло в настройках.
      const speed = this.dynamic && this.detail !== "simple" ? Math.hypot(b.vx, b.vy) / racer.def.maxSpeed : null;
      this.rig.rush(speed, fighter.nitro > 0 || fighter.frenzy > 0, frameSeconds);
      const subject = cameraSubject(sim.track, racer, this.drawn[i]);
      if (this.rig.staged) this.rig.stand(subject);
      else this.rig.update(subject, frameSeconds);
    });
    const me = this.drawn[sim.racers.indexOf(watched)];
    const poses = this.rig.horizon ? this.drawn.map((p) => (p === me ? p : this.beforeLens(p))) : this.drawn;
    this.cars.update(this.ghost ? [...poses, ghostPose(this.ghost, me)] : poses, frameSeconds);
    this.drive.update(sim, this.drawn, frameSeconds);
    this.shells.update(this.drawn, frameSeconds);
    const eye = this.rig.camera.position;
    this.combat.lens = this.rig.horizon ? { x: eye.x, y: -eye.z } : null;
    this.combat.update(sim, player, this.drawn, alpha, frameSeconds);
    this.particles.update(frameSeconds);
    this.crates.update(sim, player, frameSeconds);
    this.world?.update(player.race.strips, frameSeconds);
    this.world?.cover(watched.location, !this.rig.horizon, frameSeconds);
    this.world?.flicker(this.particles, player.car, frameSeconds);
    const { uniforms } = this.materials;
    this.rig.camera.getWorldDirection(uniforms.view.value);
    const lead = this.rig.clearSeconds;
    uniforms.base.value.set(me.on.z, sim.track.relief ? levelAhead(cameraSubject(sim.track, watched, me), lead) : 0);
    uniforms.focus.value.set(me.x, -me.y, me.x + watched.car.vx * lead, -(me.y + watched.car.vy * lead));
  }

  /** Наклон кузова и подвеска: на дороге машина лежит на ней, в воздухе смотрит туда, куда летит. */
  private settle(racer: Racer, pose: CarPose, dt: number): void {
    const { car, location } = racer;
    const { track } = this.race.sim;
    const on = footingOf(track, location);
    const [s, c] = [Math.sin(car.heading), Math.cos(car.heading)];
    const speed = Math.hypot(car.vx, car.vy);
    const climb = Math.atan(car.air > 0 && speed > 5 ? car.vz / speed : on.gx * s + on.gy * c);
    const tilt = car.air > 0 ? 0 : Math.atan(on.gx * c - on.gy * s);
    const k = 1 - Math.exp(-TILT_RATE * dt);
    pose.on = on;
    if (this.cars.night) {
      const far = roadAt(track, location.path, location.s + BEAM);
      pose.rise = (far.path.ground(far.s, location.offset).z - on.z) / BEAM;
    }
    pose.climb += (climb - pose.climb) * k;
    pose.tilt += (tilt - pose.tilt) * k;
    pose.squash *= Math.exp(-SPRING.rate * dt);
  }

  /** Соперник у самой камеры закрыл бы машину игрока и дорогу. */
  private beforeLens(car: CarPose): CarPose {
    const { x, z } = this.rig.camera.position;
    const [near, far] = REAR_FADE;
    const part = (Math.hypot(car.x - x, car.y + z) - near) / (far - near);
    if (part >= 1) return car;
    const shown = Math.max(0, part) / GHOST_OPACITY;
    return { ...car, ghost: true, shown: (car.shown ?? 1) * (car.ghost ? Math.min(1, shown) : shown) };
  }

  /** Прямоугольник вокруг машины на экране, доли ширины и высоты. null — машина за кадром. */
  boxOf(car: number): { left: number; right: number; top: number; bottom: number } | null {
    const at = this.drawn[car];
    const { camera } = this.rig;
    const { def } = this.race.sim.racers[car];
    const s = Math.sin(at.heading);
    const c = Math.cos(at.heading);
    camera.updateMatrixWorld();
    let [left, right, top, bottom] = [Infinity, -Infinity, -Infinity, Infinity];
    for (const h of [SILL, ROOF]) {
      for (const across of [-def.width / 2, def.width / 2]) {
        for (const along of [-def.length / 2, def.length / 2]) {
          const p = corner.set(at.x + c * across + s * along, at.z + h, s * across - at.y - c * along).project(camera);
          if (p.z > 1) return null;
          left = Math.min(left, p.x);
          right = Math.max(right, p.x);
          top = Math.max(top, p.y);
          bottom = Math.min(bottom, p.y);
        }
      }
    }
    if (right < -1 || left > 1 || top < -1 || top > 1.2) return null;
    return { left: 0.5 + left / 2, right: 0.5 + right / 2, top: 0.5 - top / 2, bottom: 0.5 - bottom / 2 };
  }

  /** Точка сцены на экране, доли ширины и высоты. null — позади камеры. */
  spot(x: number, y: number, h: number): { x: number; y: number } | null {
    const { camera } = this.rig;
    camera.updateMatrixWorld();
    const p = corner.set(x, h, -y).project(camera);
    return p.z > 1 ? null : { x: 0.5 + p.x / 2, y: 0.5 - p.y / 2 };
  }

  snapCamera(): void {
    const { sim, player, watched = player } = this.race;
    this.rig.snap(cameraSubject(sim.track, watched));
  }
}

/** Призрак тает рядом с игроком, чтобы не закрывать его машину. */
function ghostPose({ pose }: GhostCar, me: CarPose): CarPose {
  if (!pose) return { ...CALM_POSE, x: 0, y: 0, heading: 0, steer: 0, vx: 0, vy: 0, ghost: true, shown: 0 };
  const [near, far] = GHOST_FADE;
  const shown = Math.min(1, Math.max(0, (Math.hypot(pose.x - me.x, pose.y - me.y) - near) / (far - near)));
  const z = pose.z ?? 0;
  return { ...CALM_POSE, ...pose, z, on: { ...FLOOR, z }, ghost: true, shown };
}
