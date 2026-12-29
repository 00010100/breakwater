import type { BotFight } from "../content/rivals";
import { COMBAT } from "../content/weapons";
import type { Racer } from "../sim/racer";
import type { Commands, Slot } from "../sim/types";
import type { Random } from "./random";

/** Преследователь глазами бота. */
export interface Chaser {
  /** Сколько метров до него назад. */
  behind: number;
  /** Насколько он сбоку от линии бота, метры. */
  aside: number;
}

/**
 * Где преследователь должен быть, чтобы ловушка имела смысл, метры назад.
 * Мина взводится 0,6 с, поэтому вплотную она бесполезна.
 */
const TRAP_WINDOW = { oil: [4.5, 18], mine: [11, 30] } as const;
/** Дальше вбок ловушка в преследователя не попадёт. */
const TRAP_ASIDE = 3;
/** Кривизна дороги, при которой участок считается прямым, 1/м. */
const STRAIGHT = 0.012;

/**
 * Когда бот стреляет и сбрасывает ловушки. Заряды у него те же, что у человека:
 * по той же полосе и по тому же таймеру.
 */
export class Gunner {
  private readonly fight: BotFight;
  private readonly random: Random;
  /** Сколько секунд подряд цель на прицеле. Всё это время она видит предупреждение. */
  private aimed = 0;
  private target: Racer | null = null;
  /** Сколько секунд преследователь держится сзади. */
  private tailed = 0;
  /**
   * Пауза после выстрела, чтобы не выпустить всё сразу. Первая случайная:
   * иначе в начале каждой гонки все стреляли бы в один и тот же миг.
   */
  private rest: number;

  constructor(fight: BotFight, random: Random) {
    this.fight = fight;
    this.random = random;
    this.rest = random() * 3;
  }

  /**
   * Каждый такт: сколько цель на прицеле у готовой ракеты. Сорвалась хоть на миг —
   * отсчёт заново, поэтому предупреждение у цели всегда горит не меньше aim секунд.
   */
  watch(self: Racer, dt: number): void {
    const target = self.fighter.denial("front") === null ? (self.aim?.target ?? null) : null;
    this.aimed = target !== null && target === this.target ? this.aimed + dt : 0;
    this.target = target;
  }

  /** Цель на прицеле без перерыва достаточно долго. */
  locked(target: Racer): boolean {
    return this.target === target && this.aimed >= this.fight.aim;
  }

  /** Решение раз в dt секунд. bend — самый крутой изгиб дороги до цели. */
  think(self: Racer, dt: number, chasers: readonly Chaser[], bend: number, out: Commands): void {
    this.watchTail(self, dt, chasers);
    if (!self.canFight) return;
    this.rest = Math.max(0, this.rest - dt);
    if (this.rest > 0) return;
    if (this.wantsShot(self, bend)) this.use("front", out);
    else if (this.wantsTrap(self)) this.use("rear", out);
  }

  private use(slot: Slot, out: Commands): void {
    if (slot === "front") out.fire = true;
    else out.trap = true;
    this.rest = 1 + this.random() * 1.5;
  }

  private watchTail(self: Racer, dt: number, chasers: readonly Chaser[]): void {
    const [from, to] = TRAP_WINDOW[self.fighter.loadout.rear.kind];
    const close = chasers.some((c) => c.behind >= from && c.behind <= to && c.aside <= TRAP_ASIDE);
    this.tailed = close ? this.tailed + dt : Math.max(0, this.tailed - 2 * dt);
  }

  private wantsShot(self: Racer, bend: number): boolean {
    const { fight, target } = this;
    const { fighter } = self;
    if (!target || !this.locked(target)) return false;
    // Полная батарея всё равно больше не заряжается: беречь нечего.
    const spare = fighter.energy >= COMBAT.energy.max ? 0 : fight.reserve;
    if (fighter.energy - 1 < spare) return false;
    // Дробь вблизи бьёт втрое сильнее: ради одного заряда из трёх не стрелять.
    if (fighter.loadout.front.kind === "shotgun") {
      if ((self.aim?.pellets ?? 0) < 2) return false;
    } else if (fight.straightOnly && bend > STRAIGHT) return false;
    // Под защитой цель мигает, стрелять в неё незачем.
    return target.fighter.immune === 0;
  }

  private wantsTrap(self: Racer): boolean {
    const { fighter } = self;
    if (fighter.denial("rear")) return false;
    const patience = fighter.energy >= COMBAT.energy.max ? this.fight.tail / 2 : this.fight.tail;
    return this.tailed >= patience;
  }
}
