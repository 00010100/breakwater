import * as THREE from "three";
import type { Simulation } from "../sim/sim";
import type { CarState } from "../sim/types";
import { type CameraMode, CameraRig } from "./camera";
import { CarMesh } from "./carMesh";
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
  private readonly car: CarMesh;
  private readonly sim: Simulation;

  constructor(container: HTMLElement, sim: Simulation, mode: CameraMode) {
    this.sim = sim;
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

    this.track = new TrackMesh(sim.track);
    this.car = new CarMesh(sim.carDef);
    this.scene.add(this.track.group, this.car.group, this.debug.group);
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

  /** Рисует кадр, интерполируя между предыдущим и текущим тактом. */
  render(prev: CarState, alpha: number, frameSeconds: number): void {
    const curr = this.sim.car;
    const x = lerp(prev.x, curr.x, alpha);
    const y = lerp(prev.y, curr.y, alpha);
    const heading = lerpAngle(prev.heading, curr.heading, alpha);

    this.car.update(x, y, heading, lerp(prev.steer, curr.steer, alpha));
    this.track.setUsedStrips(this.sim.race.strips);
    this.debug.update(curr, x, y, heading);
    this.rig.update(cameraSubject(this.sim, x, y), frameSeconds);
    this.renderer.render(this.scene, this.rig.camera);
  }

  snapCamera(): void {
    this.rig.snap(cameraSubject(this.sim));
  }
}
