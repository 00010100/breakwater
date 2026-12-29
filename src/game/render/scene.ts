import * as THREE from "three";
import type { Match } from "../match";
import type { CarState, WorldEvent } from "../sim/types";
import { type CameraMode, CameraRig } from "./camera";
import { CarMesh } from "./carMesh";
import { CombatMesh } from "./combatMesh";
import { DebugOverlay } from "./debug";
import { cameraSubject } from "./subject";
import { TrackMesh } from "./trackMesh";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly debug = new DebugOverlay();
  private readonly scene = new THREE.Scene();
  private readonly rig: CameraRig;
  private readonly track: TrackMesh;
  private readonly cars: readonly CarMesh[];
  private readonly combat: CombatMesh;
  /** Где машины нарисованы в этом кадре. */
  private readonly drawn: { x: number; y: number; heading: number }[];
  private readonly match: Match;

  constructor(container: HTMLElement, match: Match, mode: CameraMode) {
    this.match = match;
    this.rig = new CameraRig(mode);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    // Базовый бюджет: DPR до 1,5.
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setClearColor(0x1f8f95);
    container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x5a6470, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.7);
    sun.position.set(-40, 60, 25);
    this.scene.add(sun);

    const { track, racers } = match.sim;
    this.track = new TrackMesh(track);
    this.cars = racers.map((r, i) => new CarMesh(r.def, match.teams[i].color));
    this.drawn = racers.map(({ car }) => ({ x: car.x, y: car.y, heading: car.heading }));
    this.combat = new CombatMesh(racers[0].def);
    this.scene.add(
      this.track.group,
      this.combat.group,
      ...this.cars.map((c) => c.group),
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
  }

  /** Новый заезд: убрать дым и след прошлого, вернуть камеру на старт. */
  reset(): void {
    this.combat.clear();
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
      Object.assign(this.drawn[i], { x, y, heading });
      this.cars[i].setGhost(racer.ghost);
      this.cars[i].setTrap(fighter.loadout.rear.kind);
      this.cars[i].setImmune(fighter.immune, fighter.breach > 0);
      this.cars[i].update(x, y, heading, lerp(a.steer, b.steer, alpha));
      if (racer !== player) return;
      this.debug.update(b, x, y, heading);
      this.rig.update(cameraSubject(sim.track, racer, x, y), frameSeconds);
    });
    this.combat.update(sim, player, this.drawn, alpha, frameSeconds);
    this.track.setUsedStrips(player.race.strips);
    this.renderer.render(this.scene, this.rig.camera);
  }

  snapCamera(): void {
    this.rig.snap(cameraSubject(this.match.sim.track, this.match.player));
  }
}
