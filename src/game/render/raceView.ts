import * as THREE from "three";
import type { LiveryId } from "../content/paints";
import type { Match } from "../match";
import type { CarState, WorldEvent } from "../sim/types";
import { type CameraMode, CameraRig } from "./camera";
import { CarFleet, type CarPose } from "./carFleet";
import { CombatMesh } from "./combatMesh";
import { DebugOverlay } from "./debug";
import { DriveEffects } from "./driveEffects";
import type { PortMaterials } from "./materials";
import { Particles, SkidMarks } from "./particles";
import { cameraSubject } from "./subject";
import type { World } from "./world";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/** Откуда светит солнце, от середины трассы. */
const SUN = new THREE.Vector3(-130, 190, 190);
/** Тени предметов у самого края карты не обрезаем. */
const SHADOW_MARGIN = 45;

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
  private readonly materials: PortMaterials;
  private readonly sun = new THREE.DirectionalLight(0xffe9c4, 3.1);
  private readonly cars: CarFleet;
  private readonly combat: CombatMesh;
  private readonly particles = new Particles(320);
  private readonly skids = new SkidMarks();
  private readonly drive: DriveEffects;
  private world: World | null = null;
  private match!: Match;
  /** Где машины нарисованы в этом кадре. */
  private drawn: CarPose[] = [];

  constructor(cars: number, materials: PortMaterials, mode: CameraMode) {
    this.materials = materials;
    this.rig = new CameraRig(mode);
    const { sun } = this;
    this.scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x9a8468, 1.55));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.normalBias = 0.12;
    sun.shadow.bias = -0.0006;
    this.scene.add(sun, sun.target);

    this.cars = new CarFleet(cars, SUN);
    this.combat = new CombatMesh(this.particles);
    this.drive = new DriveEffects(this.particles, this.skids, (...a) => this.combat.sparks(...a));
    this.scene.add(this.combat.group, this.skids.mesh, this.particles.mesh, this.cars.group, this.debug.group);
  }

  /** Поставить другую трассу. Прежнее окружение освобождается. */
  load(match: Match, world: World): void {
    this.world?.dispose();
    this.world = world;
    this.match = match;
    this.scene.add(world.group);
    this.drawn = match.sim.racers.map(({ car }) => ({ ...car, ghost: false, immune: 0, breached: false }));

    const { samples } = match.sim.track.main;
    const box = new THREE.Box2().setFromPoints(samples.map((p) => new THREE.Vector2(p.x, p.y)));
    const mid = box.getCenter(new THREE.Vector2());
    const reach = box.getSize(new THREE.Vector2()).length() / 2 + SHADOW_MARGIN;
    const { sun } = this;
    sun.target.position.set(mid.x, 0, -mid.y);
    sun.position.copy(sun.target.position).add(SUN);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 620 });
    sun.shadow.camera.updateProjectionMatrix();
    this.shadowsDirty = true;
  }

  setCameraMode(mode: CameraMode): void {
    this.rig.mode = mode;
    this.snapCamera();
  }

  resize(aspect: number): void {
    this.rig.setAspect(aspect);
  }

  get camera(): THREE.Camera {
    return this.rig.camera;
  }

  /** Простая графика: меньше частиц и без пыли за машинами. */
  setSimple(simple: boolean): void {
    this.particles.budget = simple ? 110 : 320;
    this.drive.dust = !simple;
  }

  /** Собрать машины этого заезда. Рисунок на кузове есть только у игрока. */
  dress(livery: LiveryId): void {
    const { teams, sim } = this.match;
    this.cars.setLooks(
      sim.racers.map(({ def, fighter: { loadout } }, i) => ({
        car: def.id,
        color: teams[i].color,
        design: i === 0 ? livery : "factory",
        front: loadout.front.kind,
        trap: loadout.rear.kind,
      })),
    );
  }

  /** События такта: взрывы и пуски. */
  onEvents(events: readonly WorldEvent[]): void {
    this.combat.onEvents(events);
    this.match.sim.racers.forEach((r, i) => {
      if (r.events.length > 0) this.drive.onEvents(this.drawn[i], r.events);
    });
  }

  /** Новый заезд: убрать дым и след прошлого, вернуть камеру на старт. */
  reset(): void {
    this.combat.clear();
    this.particles.clear();
    this.skids.clear();
    this.drive.clear();
    this.cars.reset();
    this.debug.clear();
    this.snapCamera();
  }

  /** Готовит кадр, интерполируя между предыдущим и текущим тактом. */
  update(prev: readonly CarState[], alpha: number, frameSeconds: number): void {
    const { sim, player } = this.match;
    sim.racers.forEach((racer, i) => {
      const a = prev[i];
      const b = racer.car;
      const x = lerp(a.x, b.x, alpha);
      const y = lerp(a.y, b.y, alpha);
      const heading = lerpAngle(a.heading, b.heading, alpha);
      const { fighter } = racer;
      Object.assign(this.drawn[i], {
        x,
        y,
        heading,
        steer: lerp(a.steer, b.steer, alpha),
        vx: lerp(a.vx, b.vx, alpha),
        vy: lerp(a.vy, b.vy, alpha),
        ghost: racer.ghost,
        immune: fighter.immune,
        breached: fighter.breach > 0,
      });
      if (racer !== player) return;
      this.debug.update(b, x, y, heading);
      this.rig.update(cameraSubject(sim.track, racer, this.drawn[i]), frameSeconds);
    });
    this.cars.update(this.drawn, frameSeconds);
    this.drive.update(sim, this.drawn, frameSeconds);
    this.combat.update(sim, player, this.drawn, alpha, frameSeconds);
    this.particles.update(frameSeconds);
    this.world?.update(player.race.strips, frameSeconds);
    const { uniforms } = this.materials;
    this.rig.camera.getWorldDirection(uniforms.view.value);
    const me = this.drawn[0];
    uniforms.focus.value.set(me.x, -me.y, me.x + player.car.vx * 0.45, -(me.y + player.car.vy * 0.45));
  }

  snapCamera(): void {
    this.rig.snap(cameraSubject(this.match.sim.track, this.match.player));
  }
}
