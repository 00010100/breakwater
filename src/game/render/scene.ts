import * as THREE from "three";
import type { RaceLike } from "../match";
import type { CameraMode } from "./camera";
import { GarageView } from "./garageView";
import { PortMaterials } from "./materials";
import { RaceView } from "./raceView";
import type { World } from "./world";

/** Предел плотности пикселей для полной и простой графики. */
const PIXEL_RATIO = { full: 1.5, simple: 1 };

/** Четыре машины гонки или игрок и призрак. */
const MAX_CARS = 4;

/** Один canvas на всю игру. В каждый момент рисуется одна сцена: гараж или заезд. */
export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly garage: GarageView;
  readonly materials: PortMaterials;
  private built: RaceView | null = null;
  private simple = false;
  /** Сколько пикселей справа и снизу занимают панели меню. */
  private insets = { right: 0, bottom: 0 };

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      stencil: true,
      powerPreference: "high-performance",
    });
    const { shadowMap, domElement } = this.renderer;
    shadowMap.enabled = true;
    shadowMap.type = THREE.PCFShadowMap;
    // Тени обеих сцен почти всегда неподвижны, поэтому пересчитываем их по просьбе.
    shadowMap.autoUpdate = false;
    this.renderer.setClearColor(0x16181c);
    container.prepend(domElement);
    // После потери контекста карту теней нужно посчитать заново.
    domElement.addEventListener("webglcontextrestored", () => {
      this.garage.shadowsDirty = true;
      if (this.built) this.built.shadowsDirty = true;
    });
    this.materials = new PortMaterials();
    this.garage = new GarageView(this.renderer, this.materials);
    this.resize();
  }

  /** Поставить трассу. Первая собирает и сцену заезда, дальше меняется только окружение. */
  loadRace(race: RaceLike, world: World, mode: CameraMode): RaceView {
    this.built ??= new RaceView(MAX_CARS, this.materials, mode);
    this.built.setSimple(this.simple);
    this.built.load(race.sim.track, world);
    this.built.show(race);
    this.resize();
    this.renderer.compile(this.built.scene, this.built.camera);
    return this.built;
  }

  /** Простая графика: меньше пикселей, частиц и пыли. */
  setSimple(simple: boolean): void {
    this.simple = simple;
    this.built?.setSimple(simple);
    this.resize();
  }

  setInsets(right: number, bottom: number): void {
    this.insets = { right, bottom };
    this.garage.resize(window.innerWidth, window.innerHeight, right, bottom);
  }

  resize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const limit = this.simple ? PIXEL_RATIO.simple : PIXEL_RATIO.full;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, limit));
    this.renderer.setSize(w, h, false);
    this.built?.resize(w / h);
    this.garage.resize(w, h, this.insets.right, this.insets.bottom);
  }

  draw(view: GarageView | RaceView): void {
    this.renderer.shadowMap.needsUpdate = view.shadowsDirty;
    view.shadowsDirty = false;
    this.renderer.render(view.scene, view.camera);
  }
}
