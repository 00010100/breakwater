import { DRIFT } from "../content/drift";
import type { DriftSpot } from "../content/driftSpots";
import { clamp, localVelocity } from "../sim/car";
import { atan2 } from "../sim/math";
import type { Racer } from "../sim/racer";
import { MAIN } from "../sim/track";
import type { Commands } from "../sim/types";
import { steerTo } from "./driver";

/** Опоздал ко входу больше чем на столько метров — поворот проходит обычно. */
const LATE = 6;
/** За сколько метров до входа бот уже подъезжает быстрее. */
const APPROACH = 45;
/** Линия просит руля меньше этого: круче поворачивать некуда, и занос сорвётся. */
const EAGER = 0.4;
/** Запас скорости на входе: тормоз её немного снимет, м/с. */
const SPARE = 1.5;
/** Сколько тактов держать тормоз на входе. */
const TAP = 6;

/** Дрифт глазами бота: те же кнопки и условия, что у человека, но место входа он знает заранее. */
export class Drifter {
  private readonly spots: readonly DriftSpot[];
  private spot: DriftSpot | null = null;
  /** Сколько тактов тормоза осталось. */
  private tap = 0;

  constructor(spots: readonly DriftSpot[]) {
    this.spots = spots;
  }

  /** Тормоз нажат ради заноса, отпускать его можно с повёрнутым рулём. */
  entering = false;

  /** Во сколько раз быстрее можно подъезжать: лишнее снимет нажатие тормоза на входе. */
  rush({ location: { path, s }, drift }: Racer, busy: boolean): number {
    if (busy || drift.way !== 0 || path !== MAIN) return 1;
    return this.spots.find(({ at }) => s > at - APPROACH && s < at + LATE)?.rush ?? 1;
  }

  /** Поправить команды, которые бот уже выбрал. busy — рядом машина или ловушка, сейчас не до этого. */
  drive({ location: { path, s }, drift, car, def }: Racer, goal: { x: number; y: number }, busy: boolean, out: Commands): void {
    this.entering = false;
    if (path !== MAIN) return;
    const { forward } = localVelocity(car);
    if (drift.way === 0) {
      if (this.tap > 0) {
        this.entering = true;
        this.tap -= 1;
        out.brake = this.tap > 0;
        out.steer = this.spot!.way * Math.max(0.55, Math.abs(out.steer));
        return;
      }
      const spot = this.spots.find(({ at }) => s >= at && s < at + LATE);
      if (!spot || busy || out.brake || forward < DRIFT.speed + SPARE || out.steer * spot.way < EAGER) return;
      this.spot = spot;
      this.tap = TAP;
      out.brake = true;
      out.steer = spot.way * Math.max(0.55, Math.abs(out.steer));
      return;
    }
    this.tap = 0;
    // Поворот кончается: рулит как обычно, и машина выравнивается сама.
    if (!this.spot || s > this.spot.to) return;
    // В заносе нос смотрит внутрь поворота: целимся туда, куда машина едет.
    const going = { ...car, heading: atan2(car.vx, car.vy) };
    out.steer = drift.way * clamp(steerTo(def, going, forward, goal) * drift.way, 0.2, 1);
    out.brake = false;
  }
}
