import type { CarDef } from "../content/cars";
import { cos, fade, sin, tan } from "./math";
import type { Loose } from "./drift";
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

/** Как бой, грунт и борт меняют машину: доли от обычного. */
export interface Condition {
  /** Боковое сцепление. */
  grip: number;
  /** Тяга мотора. */
  thrust: number;
  /** Предел скорости на этом покрытии. */
  speed: number;
  /** Сопротивление воздуха: чем оно меньше, тем выше предел при той же тяге. */
  air: number;
  /** Трение о борт: какую долю скорости оно снимает за секунду, 1/с. */
  scrape: number;
  /** Насколько нос уводит сам, рад/с. Плюс — вправо. Руль в другую сторону это гасит. */
  swerve: number;
  /** Управляемый занос. null — машина держит дорогу. */
  loose: Loose | null;
}

export const HEALTHY: Readonly<Condition> = { grip: 1, thrust: 1, speed: 1, air: 1, scrape: 0, swerve: 0, loose: null };

/** За сколько секунд тяга возвращается после тормоза. */
export const THROTTLE_SECONDS = 0.15;
/** Медленнее этого машина у борта стоит в тупике: борт помогает ей развернуться, м/с. */
export const DEAD_END_SPEED = 5;

/** Что шины и мотор делают с машиной за такт. Столкновения считает физика. */
export interface DriveForces {
  steer: number;
  /** Доля газа после этого такта. */
  throttle: number;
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
  condition: Readonly<Condition> = HEALTHY,
): DriveForces {
  const want = clamp(cmd.steer, -1, 1);
  const returning = Math.abs(want) < Math.abs(car.steer) || want * car.steer < 0;
  const steer = approach(car.steer, want, (returning ? def.steerOut : def.steerIn) * dt);

  const { forward, lateral } = localVelocity(car);
  let f = forward;

  // Тормоз отключает тягу, после него она возвращается плавно.
  const throttle = cmd.brake ? 0 : Math.min(1, car.throttle + dt / THROTTLE_SECONDS);
  if (cmd.brake) {
    // С вывернутым рулём шины заняты поворотом, тормозят слабее.
    f = approach(f, 0, def.brakeDecel * (1 - 0.35 * Math.abs(steer)) * dt);
  } else {
    // Тяге противостоит воздух: на пределе скорости они равны. Поэтому тяга
    // больше обычной поднимает и предел, а меньше обычной опускает его.
    const air = f / def.maxSpeed;
    // Грунт держит сам: на нём машина не разгоняется дальше своего предела.
    const ground = Math.min(1, Math.abs(air) / condition.speed);
    f += def.engineAccel * (throttle * condition.thrust - Math.sign(f) * Math.max(air * air * condition.air, ground * ground)) * dt;
  }
  f *= fade(condition.scrape * dt);

  const sliding = smoothstep(def.slideFrom, def.slideFull, Math.abs(lateral));
  // На масле колёса поворачиваются как обычно, но вбок почти не держат.
  const { loose } = condition;
  const grip = loose ? loose.grip * condition.grip : (def.grip + (def.slideGrip - def.grip) * sliding) * condition.grip;
  const l = approach(lateral, 0, grip * dt);
  if (loose) f += loose.keep * Math.abs(lateral - l) * (Math.abs(lateral) / Math.max(5, Math.abs(forward)));

  const targetYaw = Math.sign(f) * steer * maxYawRate(def, f, cmd.brake) * (loose?.turn ?? 1);
  // Поворот и скольжение съедают скорость.
  const cornering = Math.min(Math.abs(f * targetYaw), grip) + Math.abs(lateral) * (loose?.drag ?? 1);
  f = approach(f, 0, def.cornerDrag * cornering * dt);

  // На скорости у борта машину поворачивает только водитель. В тупике кузов
  // поддаётся борту: иначе он так и стоял бы, упёршись носом.
  const deadEnd = car.touchingWall && Math.abs(forward) < DEAD_END_SPEED;
  const yawAccel = def.yawAccel * (deadEnd ? 0.35 : 1);
  const dYaw = clamp(targetYaw + condition.swerve - car.yawRate, -yawAccel * dt, yawAccel * dt);

  const fx = sin(car.heading);
  const fy = cos(car.heading);
  const df = f - forward;
  const dl = l - lateral;
  return { steer, throttle, dvx: fx * df + fy * dl, dvy: fy * df - fx * dl, dYaw };
}

/** Что в воздухе остаётся от руля: доля обычного поворота и того, как быстро нос его набирает. */
const AIR = { turn: 0.35, accel: 0.08 };

/**
 * Полёт: шины ни за что не держатся, поэтому ни газ, ни тормоз скорость не
 * меняют, а руль едва доворачивает нос. Колёса при этом крутятся как обычно.
 */
export function glide(def: CarDef, car: CarState, cmd: Commands, dt: number): DriveForces {
  const want = clamp(cmd.steer, -1, 1);
  const steer = approach(car.steer, want, def.steerIn * dt);
  const { forward } = localVelocity(car);
  const yaw = Math.sign(forward) * steer * maxYawRate(def, forward, false) * AIR.turn;
  const most = def.yawAccel * AIR.accel * dt;
  return { steer, throttle: 1, dvx: 0, dvy: 0, dYaw: clamp(yaw - car.yawRate, -most, most) };
}
