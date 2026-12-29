import type { CarDef } from "../content/cars";
import { cos, sin, tan } from "./math";
import type { CarState, Commands } from "./types";

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const approach = (current: number, target: number, maxDelta: number) =>
  current + clamp(target - current, -maxDelta, maxDelta);

const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Продольная и поперечная (вправо) составляющие скорости относительно носа машины. */
export const localVelocity = (car: CarState) => {
  const fx = sin(car.heading);
  const fy = cos(car.heading);
  return {
    forward: car.vx * fx + car.vy * fy,
    lateral: car.vx * fy - car.vy * fx,
  };
};

/** Предел угловой скорости: на малой скорости его задаёт угол колёс, на большой — сцепление. */
export function maxYawRate(def: CarDef, speed: number, brake: boolean): number {
  const v = Math.abs(speed);
  const geometry = (v / def.wheelBase) * tan(def.maxSteer);
  const tyres = ((brake ? def.brakeTurnIn : def.turnIn) * def.grip) / Math.max(1, v);
  return Math.min(geometry, tyres);
}

/** Как бой меняет машину: доля бокового сцепления и потолок скорости, м/с. */
export interface Condition {
  grip: number;
  topSpeed: number;
}

export const HEALTHY: Condition = { grip: 1, topSpeed: Infinity };

/** Что шины и мотор делают с машиной за такт. Столкновения считает физика. */
export interface DriveForces {
  steer: number;
  /** Изменение скорости в мировых координатах. */
  dvx: number;
  dvy: number;
  /** Изменение угловой скорости. */
  dYaw: number;
}

/**
 * Скорость раскладывается на продольную и поперечную. Тяга и тормоз меняют
 * продольную, сцепление гасит поперечную, но не больше своего предела.
 * Когда руль просит больше предела, машина скользит, это и есть занос.
 */
export function drive(
  def: CarDef,
  car: CarState,
  cmd: Commands,
  dt: number,
  condition: Condition = HEALTHY,
): DriveForces {
  const want = clamp(cmd.steer, -1, 1);
  const returning = Math.abs(want) < Math.abs(car.steer) || want * car.steer < 0;
  const steer = approach(car.steer, want, (returning ? def.steerOut : def.steerIn) * dt);

  const { forward, lateral } = localVelocity(car);
  let f = forward;

  if (cmd.brake) {
    // С вывернутым рулём шины заняты поворотом, тормозят слабее.
    f = approach(f, 0, def.brakeDecel * (1 - 0.35 * Math.abs(steer)) * dt);
  } else {
    const k = clamp(f / Math.min(def.maxSpeed, condition.topSpeed), -1, 1);
    f += def.engineAccel * (1 - k * Math.abs(k)) * dt;
  }

  const sliding = smoothstep(def.slideFrom, def.slideFull, Math.abs(lateral));
  // На масле колёса поворачиваются как обычно, но вбок почти не держат.
  const grip = (def.grip + (def.slideGrip - def.grip) * sliding) * condition.grip;
  const l = approach(lateral, 0, grip * dt);

  const targetYaw = Math.sign(f) * steer * maxYawRate(def, f, cmd.brake);
  // Поворот и скольжение съедают скорость.
  const cornering = Math.min(Math.abs(f * targetYaw), grip) + Math.abs(lateral);
  f = approach(f, 0, def.cornerDrag * cornering * dt);

  // У стены кузов слушается не только руля: иначе он упирается в неё носом.
  const yawAccel = def.yawAccel * (car.touchingWall ? 0.35 : 1);
  const dYaw = clamp(targetYaw - car.yawRate, -yawAccel * dt, yawAccel * dt);

  const fx = sin(car.heading);
  const fy = cos(car.heading);
  const df = f - forward;
  const dl = l - lateral;
  return { steer, dvx: fx * df + fy * dl, dvy: fy * df - fx * dl, dYaw };
}
