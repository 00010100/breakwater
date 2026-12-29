import * as THREE from "three";
import type { Match } from "../match";
import type { CarState, WorldEvent } from "../sim/types";
import { type CameraMode, CameraRig } from "./camera";
import { CarFleet, type CarPose } from "./carFleet";
import { CombatMesh } from "./combatMesh";
import { DebugOverlay } from "./debug";
import { DriveEffects } from "./driveEffects";
import { Particles, SkidMarks } from "./particles";
import { cameraSubject } from "./subject";
import { PortMaterials } from "./materials";
import { PortWorld } from "./portWorld";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly debug = new DebugOverlay();
  private readonly scene = new THREE.Scene();
  private readonly rig: CameraRig;
  private readonly materials = new PortMaterials();
  private readonly port: PortWorld;
  private readonly cars: CarFleet;
  private readonly combat: CombatMesh;
  private readonly particles = new Particles(320);
  private readonly skids = new SkidMarks();
  private readonly drive: DriveEffects;
  /** Где машины нарисованы в этом кадре. */
  private readonly drawn: CarPose[];
  private readonly match: Match;

  constructor(container: HTMLElement, match: Match, mode: CameraMode) {
    this.match = match;
    this.rig = new CameraRig(mode);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, powerPreference: "high-performance" });
    // Базовый бюджет: DPR до 1,5.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setClearColor(0x1f8f95);
    container.appendChild(this.renderer.domElement);

    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Порт неподвижен: карта теней считается один раз.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x9a8468, 1.55));
    const sun = new THREE.DirectionalLight(0xffe9c4, 3.1);
    sun.castShadow = true;
    sun.position.set(40 - 130, 190, 110 - 90 + 60);
    sun.target.position.set(40, 0, -110);
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -190, right: 190, top: 190, bottom: -190, near: 1, far: 520 });
    sun.shadow.normalBias = 0.12;
    sun.shadow.bias = -0.0006;
    this.scene.add(sun, sun.target);

    const { track, racers } = match.sim;
    this.port = new PortWorld(track, match.routes, this.materials);
    this.cars = new CarFleet(racers.length, sun.position.clone().sub(sun.target.position));
    this.cars.setColors(match.teams.map((t) => t.color));
    this.drawn = racers.map(({ car, fighter }) => ({
      ...car,
      trap: fighter.loadout.rear.kind,
      ghost: false,
      immune: 0,
      breached: false,
    }));
    this.combat = new CombatMesh(racers[0].def, this.particles);
    this.drive = new DriveEffects(this.particles, this.skids, (...a) => this.combat.sparks(...a));
    this.scene.add(
      this.port.group,
      this.combat.group,
      this.skids.mesh,
      this.particles.mesh,
      this.cars.group,
      this.debug.group,
    );
    this.resize();
    this.snapCamera();
  }

  setCameraMode(mode: CameraMode): void {
    this.rig.mode = mode;
    this.snapCamera();
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.rig.setAspect(w / Math.max(1, h));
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

  /** Рисует кадр, интерполируя между предыдущим и текущим тактом. */
  render(prev: readonly CarState[], alpha: number, frameSeconds: number): void {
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
        trap: fighter.loadout.rear.kind,
        ghost: racer.ghost,
        immune: fighter.immune,
        breached: fighter.breach > 0,
      });
      if (racer !== player) return;
      this.debug.update(b, x, y, heading);
      this.rig.update(cameraSubject(sim.track, racer, x, y), frameSeconds);
    });
    this.cars.update(this.drawn, frameSeconds);
    this.drive.update(sim, this.drawn, frameSeconds);
    this.combat.update(sim, player, this.drawn, alpha, frameSeconds);
    this.particles.update(frameSeconds);
    this.port.update(player.race.strips, frameSeconds);
    const { uniforms } = this.materials;
    this.rig.camera.getWorldDirection(uniforms.view.value);
    const me = this.drawn[0];
    uniforms.focus.value.set(me.x, -me.y, me.x + player.car.vx * 0.45, -(me.y + player.car.vy * 0.45));
    this.renderer.render(this.scene, this.rig.camera);
  }

  snapCamera(): void {
    this.rig.snap(cameraSubject(this.match.sim.track, this.match.player));
  }
}
