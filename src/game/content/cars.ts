/** Характеристики машины. Метры, секунды, радианы. Стартовые гипотезы для тестов. */
export interface CarDef {
  id: string;
  name: string;
  length: number;
  width: number;
  mass: number;
  /** Максимальная скорость, м/с. */
  maxSpeed: number;
  /** Ускорение с места, м/с². Падает до нуля к максимальной скорости. */
  engineAccel: number;
  brakeDecel: number;
  wheelBase: number;
  /** Предел угла колёс на малой скорости. */
  maxSteer: number;
  /** Скорость поворота руля: доля полного хода в секунду, от центра и к центру. */
  steerIn: number;
  steerOut: number;
  /** Боковое сцепление, м/с²: пока держится и когда уже скользит. */
  grip: number;
  slideGrip: number;
  /** Боковая скорость, при которой сцепление начинает падать и упало совсем, м/с. */
  slideFrom: number;
  slideFull: number;
  /** Насколько руль просит больше, чем даёт сцепление: обычно и с тормозом. */
  turnIn: number;
  brakeTurnIn: number;
  /** Какая доля бокового ускорения уходит в потерю скорости. */
  cornerDrag: number;
  /** Как быстро кузов набирает угловую скорость, рад/с². */
  yawAccel: number;
  armour: number;
}

/** Хэтчбек «Шершень»: 112 км/ч, 0–80 км/ч за 3,2 с. */
export const SHERSHEN: CarDef = {
  id: "shershen",
  name: "Шершень",
  length: 4.2,
  width: 1.9,
  mass: 1100,
  maxSpeed: 112 / 3.6,
  engineAccel: 8.7,
  brakeDecel: 18,
  wheelBase: 2.6,
  maxSteer: 0.6,
  steerIn: 6,
  steerOut: 9,
  grip: 13.5,
  slideGrip: 11,
  slideFrom: 1.5,
  slideFull: 6,
  turnIn: 1.2,
  brakeTurnIn: 1.5,
  cornerDrag: 0.3,
  yawAccel: 16,
  armour: 100,
};
