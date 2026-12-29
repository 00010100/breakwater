import * as THREE from "three";

/**
 * track — плавно поворачивается по касательной трассы, занос её не вращает.
 * fixed — азимут не меняется, есть только упреждение по скорости.
 */
export type CameraMode = "track" | "fixed";

/** Высота видимой области ортокамеры, метры. */
export const VIEW_HEIGHT = 40;
/** Наклон вниз от горизонта. Ниже 60°, чтобы у машин были видны борта, а не только крыша. */
export const PITCH = THREE.MathUtils.degToRad(48);
/** Сдвиг камеры вбок: она стоит сзади и правее машины, а не строго за ней. */
const SIDE_ANGLE = THREE.MathUtils.degToRad(22);
/** Упреждение по скорости, секунды. Без поворота камеры его нужно больше. */
const LOOKAHEAD_SECONDS: Record<CameraMode, number> = { track: 0.3, fixed: 0.46 };
/** На сколько машина ниже центра экрана, доля высоты кадра. */
const CAR_BELOW_CENTER: Record<CameraMode, number> = { track: 0.11, fixed: 0 };
/** Как быстро камера догоняет машину и поворот трассы, 1/с. */
const FOLLOW_RATE = 6;
const TURN_RATE = 3;
const DISTANCE = 120;

export interface CameraSubject {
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
  mode: CameraMode;
  /** Куда смотрит камера по земле. */
  private azimuth = -SIDE_ANGLE;
  private readonly focus = new THREE.Vector2();
  private readonly wanted = new THREE.Vector2();
  private readonly target = new THREE.Vector3();

  constructor(mode: CameraMode = "track") {
    this.mode = mode;
  }

  setAspect(aspect: number): void {
    this.camera.top = VIEW_HEIGHT / 2;
    this.camera.bottom = -VIEW_HEIGHT / 2;
    this.camera.left = (-VIEW_HEIGHT / 2) * aspect;
    this.camera.right = (VIEW_HEIGHT / 2) * aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Мгновенно встать на машину: старт, возврат на трассу, смена режима. */
  snap(car: CameraSubject): void {
    this.azimuth = this.wantedAzimuth(car);
    this.aim(car);
    this.focus.copy(this.wanted);
    this.place();
  }

  update(car: CameraSubject, frameSeconds: number): void {
    const turn = wrapAngle(this.wantedAzimuth(car) - this.azimuth);
    this.azimuth += turn * (1 - Math.exp(-TURN_RATE * frameSeconds));
    this.aim(car);
    this.focus.lerp(this.wanted, 1 - Math.exp(-FOLLOW_RATE * frameSeconds));
    this.place();
  }

  private wantedAzimuth(car: CameraSubject): number {
    return (this.mode === "track" ? car.trackHeading : 0) - SIDE_ANGLE;
  }

  private aim(car: CameraSubject): void {
    // Метры по земле «вверх по экрану» длиннее на 1/sin(наклона).
    const up = (VIEW_HEIGHT * CAR_BELOW_CENTER[this.mode]) / Math.sin(PITCH);
    const lead = LOOKAHEAD_SECONDS[this.mode];
    this.wanted.set(
      car.x + car.vx * lead + Math.sin(this.azimuth) * up,
      car.y + car.vy * lead + Math.cos(this.azimuth) * up,
    );
  }

  private place(): void {
    const back = Math.cos(PITCH) * DISTANCE;
    // Сим x/y → мир x/-z.
    this.target.set(this.focus.x, 0, -this.focus.y);
    this.camera.position.set(
      this.focus.x - Math.sin(this.azimuth) * back,
      Math.sin(PITCH) * DISTANCE,
      -(this.focus.y - Math.cos(this.azimuth) * back),
    );
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }
}
