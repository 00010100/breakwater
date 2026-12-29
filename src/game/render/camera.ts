import * as THREE from "three";

/** Высота видимой области ортокамеры, метры. */
export const VIEW_HEIGHT = 44;
/** Наклон вниз от горизонта. Ниже 60°, чтобы у машин были видны борта, а не только крыша. */
const PITCH = THREE.MathUtils.degToRad(48);
/** Сдвиг камеры вбок: она стоит сзади и правее машины, а не строго за ней. */
const SIDE_ANGLE = THREE.MathUtils.degToRad(28);
/** Упреждение по скорости, секунды. */
const LOOKAHEAD_SECONDS = 0.45;
/** На сколько машина ниже центра экрана, доля высоты кадра. */
const CAR_BELOW_CENTER = 0.12;
const DISTANCE = 120;

export interface CameraSubject {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/**
 * Ортокамера 3/4. Работает в координатах симуляции (x/y, метры),
 * в мир Three.js переводит только в самом конце.
 */
export class CameraRig {
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
  private readonly focus = new THREE.Vector2();
  private readonly wanted = new THREE.Vector2();
  private readonly target = new THREE.Vector3();

  setAspect(aspect: number): void {
    this.camera.top = VIEW_HEIGHT / 2;
    this.camera.bottom = -VIEW_HEIGHT / 2;
    this.camera.left = (-VIEW_HEIGHT / 2) * aspect;
    this.camera.right = (VIEW_HEIGHT / 2) * aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Мгновенно встать на машину: старт, возврат на трассу. */
  snap(car: CameraSubject): void {
    this.aim(car);
    this.focus.copy(this.wanted);
    this.place();
  }

  update(car: CameraSubject, frameSeconds: number): void {
    this.aim(car);
    this.focus.lerp(this.wanted, 1 - Math.exp(-6 * frameSeconds));
    this.place();
  }

  /** Куда смотрит камера по земле: 0 — вдоль +y, по часовой стрелке. */
  private get azimuth(): number {
    return -SIDE_ANGLE;
  }

  private aim(car: CameraSubject): void {
    // Метры по земле «вверх по экрану» длиннее на 1/sin(наклона).
    const up = (VIEW_HEIGHT * CAR_BELOW_CENTER) / Math.sin(PITCH);
    this.wanted.set(
      car.x + car.vx * LOOKAHEAD_SECONDS + Math.sin(this.azimuth) * up,
      car.y + car.vy * LOOKAHEAD_SECONDS + Math.cos(this.azimuth) * up,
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
  }
}
