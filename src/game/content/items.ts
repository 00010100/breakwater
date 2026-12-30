import balance from "./balance.json";
import { WIDEST } from "./cars";

// Предметы третьего слота: выпадают из ящиков на трассе, действуют один раз и
// заряда не просят. Метры, секунды. Стартовые гипотезы для тестов. Числа нитро,
// ЭМИ, волны и «Шаленства» лежат в balance.json.

const { nitro, emp, pulse, frenzy } = balance;

export const ITEMS = {
  /** top и thrust — множители предела скорости и тяги. */
  nitro: { top: nitro.topSpeedMultiplier, thrust: nitro.accelerationMultiplier, seconds: nitro.seconds },
  /** Гасит одно чужое попадание, пятно или толчок. */
  shield: { seconds: 3 },
  /**
   * Ударная волна: тормозит и сносит вбок всех, кого видно. До full метров — в
   * полную силу, дальше слабеет и у radius сходит на нет. loss — доля хода,
   * push — толчок вбок, м/с. Чужие ракеты в полёте сбивает.
   */
  impulse: { radius: pulse.radiusMeters, full: pulse.fullStrengthMeters, loss: pulse.maxSpeedLossFraction, push: pulse.maxImpulseMetersPerSecond },
  /** Возвращает броню, но не выше полной. С полной бронёй и во время пробоя не срабатывает. */
  repair: { armour: 25 },
  /**
   * Ракета с наведением. Летит и без цели: каждый такт ищет ближайшую машину в
   * конусе cone в каждую сторону, не дальше reach и на виду. Держит цель, пока
   * видит её и та не ушла за hold. За секунду доворачивает не больше чем на
   * turn: это радиус 93 м, поэтому на шпильке она уходит в борт.
   */
  interceptor: {
    damage: 40,
    speed: 68,
    range: 340,
    life: 5,
    reach: 150,
    cone: (30 * Math.PI) / 180,
    hold: (45 * Math.PI) / 180,
    turn: (42 * Math.PI) / 180,
    radius: 0.25,
  },
  /**
   * Разряд через warn секунд после нажатия бьёт по всем соперникам на трассе:
   * keep — доля хода, которая остаётся сразу, потом seconds секунд ниже предел и
   * тяга, lock секунд молчат передний и задний модули. Третий слот работает.
   * Ещё immune секунд новый разряд на машину не действует.
   */
  emp: {
    warn: emp.warningSeconds,
    keep: emp.speedMultiplier,
    top: emp.topSpeedMultiplier,
    thrust: emp.accelerationMultiplier,
    seconds: emp.slowSeconds,
    lock: emp.weaponLockSeconds,
    immune: emp.immunitySeconds,
  },
  /**
   * «Шаленство»: машина быстрее и неуязвима, но стены и чужие кузова для неё
   * обычные. Предел скорости и тяга — множители, kick — прибавка при включении
   * с хода, м/с. Прибавка не выводит за новый предел. За fade секунд после
   * конца предел возвращается плавно, warn — за сколько до конца звучит сигнал.
   */
  frenzy: {
    seconds: frenzy.seconds,
    top: frenzy.topSpeedMultiplier,
    thrust: frenzy.accelerationMultiplier,
    kick: 12 / 3.6,
    fade: 0.5,
    warn: 0.5,
  },
} as const;

export type ItemId = keyof typeof ITEMS;
export const ITEM_IDS = Object.keys(ITEMS) as ItemId[];

/** Ящик: половина стороны, метры. Подбирается касанием кузова. */
export const CRATE_HALF = 0.8;
/** Коридор одной машины и запас до борта, по которым считается, сколько ящиков встанет в ряд, метры. */
export const CRATE_LANE = { width: WIDEST + 0.5, side: 0.5 } as const;
