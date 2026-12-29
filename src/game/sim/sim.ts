import type { CarState, Commands, SimState } from "./types";

/** Фиксированный шаг симуляции. */
export const SIM_DT = 1 / 60;

/** Стартовые гипотезы для теста, не баланс. */
export const CAR_TUNING = {
  maxSpeed: 26, // м/с, ~94 км/ч
  throttleAccel: 9, // м/с²
  brakeDecel: 22, // м/с²
  drag: 0.35, // доля скорости в секунду, при отпущенном газе
  wheelBase: 2.6, // м
  maxSteer: 0.55, // рад, на месте
  minSteerAtSpeed: 0.12, // рад, на максимальной скорости
  steerRate: 4, // рад/с, скорость поворота руля
  lateralGrip: 28, // м/с², сколько бокового импульса гасит сцепление
} as const;

export const createSimState = (): SimState => ({
  tick: 0,
  time: 0,
  car: { x: 0, y: 0, heading: 0, vx: 0, vy: 0, steerAngle: 0 },
});

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const approach = (current: number, target: number, maxDelta: number) =>
  current + clamp(target - current, -maxDelta, maxDelta);

/** Продольная и поперечная составляющие скорости относительно носа машины. */
export const localVelocity = (car: CarState) => {
  const fx = Math.sin(car.heading);
  const fy = Math.cos(car.heading);
  return {
    forward: car.vx * fx + car.vy * fy,
    lateral: car.vx * fy - car.vy * fx,
  };
};

function stepCar(car: CarState, cmd: Commands, dt: number): void {
  const t = CAR_TUNING;
  const fx = Math.sin(car.heading);
  const fy = Math.cos(car.heading);
  // Правый вектор: при heading = 0 нос смотрит в +y, право — в +x.
  const rx = fy;
  const ry = -fx;

  let { forward, lateral } = localVelocity(car);

  // Тяга и торможение. Автогаз, тормоз его отключает.
  if (cmd.brake) {
    forward = approach(forward, 0, t.brakeDecel * dt);
  } else if (forward < t.maxSpeed) {
    forward = Math.min(t.maxSpeed, forward + t.throttleAccel * dt);
  } else {
    forward -= forward * t.drag * dt;
  }

  // Боковое сцепление гасит поперечную скорость, но не больше лимита.
  lateral = approach(lateral, 0, t.lateralGrip * dt);

  // На скорости угол руля уменьшается.
  const speedK = clamp(Math.abs(forward) / t.maxSpeed, 0, 1);
  const steerLimit = t.maxSteer + (t.minSteerAtSpeed - t.maxSteer) * speedK;
  const targetSteer = clamp(cmd.steer, -1, 1) * steerLimit;
  car.steerAngle = approach(car.steerAngle, targetSteer, t.steerRate * dt);

  // Велосипедная модель: скорость поворота от угла руля и продольной скорости.
  car.heading += (forward / t.wheelBase) * Math.tan(car.steerAngle) * dt;

  car.vx = fx * forward + rx * lateral;
  car.vy = fy * forward + ry * lateral;
  car.x += car.vx * dt;
  car.y += car.vy * dt;
}

/** Один такт: команды → тяга, тормоз и сцепление → движение. */
export function step(state: SimState, cmd: Commands): void {
  stepCar(state.car, cmd, SIM_DT);
  state.tick += 1;
  state.time = state.tick * SIM_DT;
}

export function resetCar(state: SimState): void {
  state.car = createSimState().car;
}

export const cloneCar = (car: CarState): CarState => ({ ...car });
