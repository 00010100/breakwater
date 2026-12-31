import type { BotFight } from "../content/rivals";
import { COMBAT } from "../content/weapons";
import { cos, sin } from "../sim/math";
import type { Crate } from "../sim/crates";
import type { Racer } from "../sim/racer";
import type { Threat } from "../sim/threats";
import type { Commands, ModuleSlot } from "../sim/types";
import type { Random } from "./random";

/** Преследователь глазами бота. */
export interface Chaser {
  /** Сколько метров до него назад. */
  behind: number;
  /** Насколько он сбоку от линии бота, метры. */
  aside: number;
}

/** До скольких метров назад ловушка имеет смысл: дальше преследователь успеет объехать. Вплотную лучше всего. */
const TRAP_REACH = { oil: 10, mine: 7 } as const;
/** Ближе этого вбок преследователь въедет в ловушку, метры. */
const TRAP_ASIDE = { oil: 2.3, mine: 2 } as const;
/** Приманку у ящиков оставляют тому, кто ещё не видит её за кормой, метры. */
const BAIT_GAP = 8;
/** На ящик, до которого столько метров, ракету не тратят: ближе его возьмёт кузов, а дальше успеют другие. */
const LOOT_FROM = 18;
const LOOT_TO = 110;
/** Кривизна дороги, при которой участок считается прямым, 1/м. */
export const STRAIGHT = 0.012;
/** Мину успеет встретить ракета, которой лететь от стольких до стольких секунд. */
const DEFEND_ETA = [0.12, 1.6] as const;
/** Цель пропала на столько секунд — следующая встреча уже новый шанс. */
const LOST_SECONDS = 0.5;

/**
 * Один шанс атаки: цель видна, модуль готов. Решение, пользоваться ли им, бот
 * принимает один раз. Иначе за несколько кадров выстрелил бы даже самый слабый.
 */
class Chance {
  private open = false;
  private used = false;
  private lost = 0;

  /** possible — цель есть, ready — модуль готов. Новая перезарядка даёт новый шанс. */
  watch(possible: boolean, ready: boolean, share: number, random: Random, dt: number): void {
    if (!ready) this.open = false;
    else if (possible) {
      this.lost = 0;
      if (this.open) return;
      this.open = true;
      this.used = random() < share;
    } else if (this.open) {
      this.lost += dt;
      if (this.lost >= LOST_SECONDS) this.open = false;
    }
  }

  get taken(): boolean {
    return this.open && this.used;
  }
}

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
  /** От каких ракет бот решил закрыться миной, по номерам. */
  private readonly answers = new Map<number, boolean>();
  private readonly shot = new Chance();
  private readonly drop = new Chance();
  private readonly treat = new Chance();
  /** Во что бот решил стрелять: в машину или в ящик. */
  mark: Racer | Crate | null = null;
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
    // Под защитой цель мигает, стрелять в неё незачем: это ещё не шанс.
    this.shot.watch(target !== null && target.fighter.immune === 0, self.fighter.denial("front") === null, this.share, this.random, dt);
  }

  /** Ящик на линии огня стоит заряда: дольше ехать, чем лететь ракете. Решение одно на каждый случай. */
  private wantsLoot(self: Racer, dt: number): boolean {
    const { prize, fighter } = self;
    const worth = prize !== null && prize.distance > LOOT_FROM && prize.distance < LOOT_TO;
    this.treat.watch(worth, fighter.denial("front") === null, this.fight.loot ?? 0, this.random, dt);
    return worth && this.treat.taken && fighter.energy > this.fight.reserve;
  }

  private get share(): number {
    return this.fight.attack ?? 1;
  }

  /** Цель на прицеле без перерыва достаточно долго. */
  locked(target: Racer): boolean {
    return this.target === target && this.aimed >= this.fight.aim;
  }

  /**
   * Решение раз в dt секунд. bend — самый крутой изгиб дороги до цели, here — под
   * колёсами: по нему видно, вышел ли бот из поворота. bait — только что проехали
   * место с предметом: преследователь поедет туда же.
   */
  think(self: Racer, dt: number, chasers: readonly Chaser[], bend: number, here: number, bait: boolean, threat: Threat | null, out: Commands): void {
    this.watchTail(self, dt, chasers);
    const loot = this.wantsLoot(self, dt);
    if (!self.canFight) return;
    // Защита не ждёт паузы между выстрелами, но заряд и перезарядка нужны и ей.
    if (this.defends(self, threat)) return this.use("rear", out);
    this.rest = Math.max(0, this.rest - dt);
    if (this.rest > 0) return;
    // Средний бережёт ракету до выхода из поворота: там цель идёт прямо. Дробь бьёт вплотную, ей всё равно.
    const patient = this.fight.plan === "charge" && self.fighter.loadout.front.kind === "rocket" && self.fighter.energy < COMBAT.energy.max;
    if (!(patient && here > STRAIGHT) && this.wantsShot(self, bend)) this.shoot(this.target, out);
    else if (loot) this.shoot(self.prize!.crate, out);
    else if (this.wantsTrap(self) || (bait && this.baits(self, chasers))) this.use("rear", out);
  }

  /**
   * Ракету сзади ловит мина. Бот решает про каждую ракету один раз и только когда
   * её видно: до машины команда дойдёт через его обычную задержку реакции.
   */
  private defends(self: Racer, threat: Threat | null): boolean {
    const { fighter, car } = self;
    if (!threat || fighter.loadout.rear.kind !== "mine" || fighter.denial("rear") || fighter.shield > 0 || fighter.immune > 0) return false;
    const [from, to] = DEFEND_ETA;
    if (threat.eta! < from || threat.eta! > to) return false;
    const behind = (threat.x - car.x) * sin(car.heading) + (threat.y - car.y) * cos(car.heading) < 0;
    if (!behind) return false;
    const id = threat.id!;
    const known = this.answers.get(id);
    if (known !== undefined) return false;
    const answer = this.random() < (this.fight.defend ?? 0);
    this.answers.set(id, answer);
    return answer;
  }

  private shoot(mark: Racer | Crate | null, out: Commands): void {
    this.mark = mark;
    this.use("front", out);
  }

  private use(slot: ModuleSlot, out: Commands): void {
    if (slot === "front") out.fire = true;
    else out.trap = true;
    this.rest = 1 + this.random() * 1.5;
  }

  private watchTail(self: Racer, dt: number, chasers: readonly Chaser[]): void {
    const { kind } = self.fighter.loadout.rear;
    const close = chasers.some((c) => c.behind <= TRAP_REACH[kind] && c.aside <= TRAP_ASIDE[kind]);
    this.tailed = close ? this.tailed + dt : Math.max(0, this.tailed - 2 * dt);
    this.drop.watch(close, self.fighter.denial("rear") === null, this.share, this.random, dt);
  }

  private wantsShot(self: Racer, bend: number): boolean {
    const { fight, target } = this;
    const { fighter } = self;
    if (!target || !this.shot.taken || !this.locked(target)) return false;
    // Полная батарея всё равно больше не заряжается: беречь нечего.
    const spare = fighter.energy >= COMBAT.energy.max ? 0 : fight.reserve;
    if (fighter.energy - 1 < spare) return false;
    // Дробь вблизи бьёт втрое сильнее: ради одного заряда из трёх не стрелять.
    if (fighter.loadout.front.kind === "shotgun") {
      if ((self.aim?.pellets ?? 0) < 2) return false;
    } else if (fight.straightOnly && bend > STRAIGHT) return false;
    return target.fighter.immune === 0;
  }

  /** Сильный оставляет ловушку там, куда едут за предметом, если зарядов хватает. */
  private baits({ fighter }: Racer, chasers: readonly Chaser[]): boolean {
    return this.fight.plan === "full" && fighter.energy >= 2 && fighter.denial("rear") === null && chasers.some((c) => c.behind > BAIT_GAP);
  }

  private wantsTrap(self: Racer): boolean {
    const { fighter } = self;
    if (!this.drop.taken || fighter.denial("rear")) return false;
    const patience = fighter.energy >= COMBAT.energy.max ? this.fight.tail / 2 : this.fight.tail;
    return this.tailed >= patience;
  }
}
