import balance from "./balance.json";

const { drift } = balance;
const RAD = Math.PI / 180;

/** Ускорение за дрифт: первый и второй уровень. */
export interface DriftStage {
  /** Сколько секунд управляемого скольжения его дают. */
  hold: number;
  seconds: number;
  top: number;
  thrust: number;
}

/**
 * Дрифт: коротко нажать тормоз в повороте и дальше рулить. Числа ступеней и
 * углов из balance.json, остальное подобрано к нашему сцеплению.
 */
export const DRIFT = {
  /** Включён ли, пока игрок сам не выбрал. */
  usual: drift.enabledByDefault,
  /** Вход: скорость, доля руля и сколько держать тормоз, секунды. */
  speed: drift.minSpeedKmh / 3.6,
  steer: 0.4,
  tap: [0.08, 0.3],
  /** Скольжение, за которое копится ускорение, радианы. */
  slip: [drift.slipDegrees[0] * RAD, drift.slipDegrees[1] * RAD],
  /** Выровнялась до out радиан на calm секунд — занос кончился. */
  out: 8 * RAD,
  calm: 0.15,
  /** Не сорвалась в занос за столько секунд — входа не было. */
  patience: 0.7,
  /** Дальше этого машину уже развернуло. */
  spun: 65 * RAD,
  /** Поворотом считается дорога не прямее этого радиуса, метры: на прямой виляние ничего не даёт. */
  radius: 110,
  /** Угол заноса при слабом и полном руле, радианы. Его держит ведущая ось сама. */
  angle: [14 * RAD, 24 * RAD],
  /** Как резко машина возвращается к этому углу, м/с² на радиан. */
  spring: 60,
  /** Меньше этой доли сцепления шины в заносе не теряют: иначе на входе машина уезжала бы прямо. */
  least: 0.6,
  /** Нос поворачивается быстрее, а ход, который шины гасят боком, частью возвращается вперёд. */
  turn: 1.12,
  kick: 2.2,
  drag: 0.3,
  keep: 0.6,
  stages: drift.stages.map((s): DriftStage => ({ hold: s.holdSeconds, seconds: s.boostSeconds, top: s.topSpeedMultiplier, thrust: s.accelerationMultiplier })),
} as const;
