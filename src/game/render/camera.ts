import * as THREE from "three";
import { RoadFollow, type RoadSubject } from "./roadFollow";

/**
 * Виды по порядку переключения, от самого спокойного к самому подвижному.
 * calm, far, top — мир не вращается совсем, отличаются масштаб и наклон.
 * slow — поворачивается медленно, по среднему направлению длинного участка.
 * turn — вид первых этапов: быстро поворачивается за каждым изгибом трассы.
 */
export const CAMERA_MODES = ["calm", "far", "top", "slow", "turn"] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

export const nextCamera = (mode: CameraMode): CameraMode =>
  CAMERA_MODES[(CAMERA_MODES.indexOf(mode) + 1) % CAMERA_MODES.length];

interface View {
  /** Высота видимой области, метры. */
  height: number;
  /** Наклон вниз от горизонта, градусы. Ниже 60 у машин видны борта, а не только крыша. */
  pitch: number;
}

const VIEWS: Record<CameraMode, View> = {
  calm: { height: 52, pitch: 48 },
  far: { height: 68, pitch: 52 },
  top: { height: 56, pitch: 66 },
  slow: { height: 52, pitch: 50 },
  turn: { height: 40, pitch: 48 },
};

/** Сдвиг камеры вбок: она стоит сзади и правее машины, а не строго за ней. */
const SIDE_ANGLE = THREE.MathUtils.degToRad(22);
/** Вид turn: упреждение по скорости в секундах и на сколько машина ниже центра, доля кадра. */
const LOOKAHEAD_SECONDS = 0.3;
const CAR_BELOW_CENTER = 0.11;
/** Вид turn: как быстро камера догоняет машину и поворот трассы, 1/с. */
const FOLLOW_RATE = 6;
const TURN_RATE = 3;
const DISTANCE = 120;

export interface CameraSubject extends RoadSubject {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Направление трассы чуть впереди машины, радианы. 0 — вдоль +y, по часовой стрелке. */
  trackHeading: number;
}

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Ортокамера 3/4. Работает в координатах симуляции (x/y, метры),
 * в мир Three.js переводит только в самом конце.
 */
export class CameraRig {
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
  private view: CameraMode;
  private aspect = 1;
  private readonly road = new RoadFollow();
  /** Куда смотрит камера по земле. */
  private azimuth = -SIDE_ANGLE;
  private readonly focus = new THREE.Vector2();
  private readonly wanted = new THREE.Vector2();
  private readonly target = new THREE.Vector3();

  constructor(mode: CameraMode = CAMERA_MODES[0]) {
    this.view = mode;
    this.setAspect(this.aspect);
  }

  get mode(): CameraMode {
    return this.view;
  }

  /** После смены вида вызвать snap: наезд и поворот между видами укачивали бы. */
  set mode(mode: CameraMode) {
    this.view = mode;
    this.setAspect(this.aspect);
  }

  setAspect(aspect: number): void {
    this.aspect = aspect;
    const half = VIEWS[this.view].height / 2;
    this.camera.top = half;
    this.camera.bottom = -half;
    this.camera.left = -half * aspect;
    this.camera.right = half * aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Мгновенно встать на машину: старт, возврат на трассу, смена режима. */
  snap(car: CameraSubject): void {
    if (this.view === "turn") {
      this.azimuth = car.trackHeading - SIDE_ANGLE;
      this.aim(car);
      this.focus.copy(this.wanted);
    } else {
      this.road.snap(car);
      this.ride();
    }
    this.place();
  }

  update(car: CameraSubject, frameSeconds: number): void {
    if (this.view === "turn") {
      const turn = wrapAngle(car.trackHeading - SIDE_ANGLE - this.azimuth);
      this.azimuth += turn * (1 - Math.exp(-TURN_RATE * frameSeconds));
      this.aim(car);
      this.focus.lerp(this.wanted, 1 - Math.exp(-FOLLOW_RATE * frameSeconds));
    } else {
      this.road.update(car, frameSeconds);
      this.ride();
    }
    this.place();
  }

  /** Спокойные виды: кадр едет по дороге, а не за машиной. */
  private ride(): void {
    this.azimuth = (this.view === "slow" ? this.road.heading : 0) - SIDE_ANGLE;
    this.focus.set(this.road.focus.x, this.road.focus.y);
  }

  private aim(car: CameraSubject): void {
    // Метры по земле «вверх по экрану» длиннее на 1/sin(наклона).
    const { height, pitch } = VIEWS.turn;
    const up = (height * CAR_BELOW_CENTER) / Math.sin(THREE.MathUtils.degToRad(pitch));
    this.wanted.set(
      car.x + car.vx * LOOKAHEAD_SECONDS + Math.sin(this.azimuth) * up,
      car.y + car.vy * LOOKAHEAD_SECONDS + Math.cos(this.azimuth) * up,
    );
  }

  private place(): void {
    const pitch = THREE.MathUtils.degToRad(VIEWS[this.view].pitch);
    const back = Math.cos(pitch) * DISTANCE;
    // Сим x/y → мир x/-z.
    this.target.set(this.focus.x, 0, -this.focus.y);
    this.camera.position.set(
      this.focus.x - Math.sin(this.azimuth) * back,
      Math.sin(pitch) * DISTANCE,
      -(this.focus.y - Math.cos(this.azimuth) * back),
    );
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }
}
