import { COMBAT, type Loadout, type OilDef } from "../content/weapons";
import type { StateIO } from "./state";
import type { Denial, HitResult, SimEvent, Slot } from "./types";

/**
 * Боевое состояние одной машины: заряды, таймеры модулей, броня и защита.
 * Не знает про физику и других машин. Живёт один заезд.
 */
export class Fighter {
  loadout: Loadout;
  readonly maxArmour: number;
  armour: number;
  energy: number = COMBAT.energy.start;
  /** Сколько секунд осталось до готовности каждого модуля. */
  readonly cooldown: Record<Slot, number> = { front: 0, rear: 0 };
  /** Сколько ещё секунд машина едет медленно после пробоя. */
  breach = 0;
  /** Сколько ещё секунд действует защита. */
  immune = 0;
  /** Сколько ещё секунд машина скользит на масле. */
  slide = 0;

  /** Секунд накоплено до следующего заряда. */
  private charging = 0;
  private grip = 1;
  private pull = 1;
  private topSpeed = Infinity;
  /** Сколько секунд назад машина получила урон. */
  private sinceHurt = Infinity;
  private oilBlock = 0;

  constructor(loadout: Loadout, maxArmour: number) {
    this.loadout = loadout;
    this.maxArmour = maxArmour;
    this.armour = maxArmour;
  }

  /** Готовность следующего заряда, 0–1. */
  get charge(): number {
    return this.charging / COMBAT.energy.rechargeSeconds;
  }

  /** Почему модуль сейчас не сработает. null — готов. */
  denial(slot: Slot): Denial | null {
    if (this.cooldown[slot] > 0) return "cooldown";
    return this.energy < 1 ? "energy" : null;
  }

  spend(slot: Slot): void {
    this.energy -= 1;
    this.cooldown[slot] = this.loadout[slot].cooldown;
  }

  /** Полоса подзарядки. */
  addCharge(): void {
    this.energy = Math.min(COMBAT.energy.max, this.energy + 1);
  }

  /** Вернуть часть брони, но не больше полной. Возвращает, сколько прибавилось на самом деле. */
  repair(amount: number): number {
    if (this.breach > 0) return 0;
    const before = this.armour;
    this.armour = Math.min(this.maxArmour, before + amount);
    return this.armour - before;
  }

  /** Линия круга. Недавний урон ремонт отменяет, а не откладывает; после финиша чинить незачем. */
  private lapRepair(events: SimEvent[]): void {
    const { armour, quietSeconds } = COMBAT.lapRepair;
    if (this.sinceHurt < quietSeconds || events.some((e) => e.type === "finish")) return;
    const added = this.repair(armour);
    if (added > 0) events.push({ type: "patched", armour: added });
  }

  /** Попадание. keep — какая доля скорости остаётся сразу после него. */
  hit(damage: number, speed: number): { result: HitResult; keep: number } {
    if (this.immune > 0) return { result: "immune", keep: 1 };
    // Несколько попаданий подряд тормозят как одно.
    const slowed = this.sinceHurt < COMBAT.hit.gap;
    this.sinceHurt = 0;
    this.armour = Math.max(0, this.armour - damage);
    if (this.armour > 0) return { result: "hit", keep: slowed ? 1 : COMBAT.hit.speed };
    const before = slowed ? speed / COMBAT.hit.speed : speed;
    const { breach } = COMBAT;
    this.breach = breach.seconds;
    this.immune = breach.immunity;
    this.slide = 0;
    this.topSpeed = Math.max(breach.minSpeed, before * breach.speed);
    return { result: "breach", keep: Math.min(1, this.topSpeed / Math.max(speed, 1e-6)) };
  }

  /** Наехала на масло. false — масло сейчас не действует. */
  slip(oil: OilDef): boolean {
    if (this.immune > 0 || this.oilBlock > 0) return false;
    this.grip = oil.grip;
    this.pull = oil.thrust;
    this.slide = oil.slide;
    this.oilBlock = oil.block;
    return true;
  }

  /** Доля бокового сцепления: на масле шины держат хуже. */
  get tyreGrip(): number {
    return this.slide > 0 ? this.grip : 1;
  }

  /** Доля тяги: ведущие колёса в масле буксуют. */
  get thrust(): number {
    return this.slide > 0 ? this.pull : 1;
  }

  /** Быстрее этого машина после пробоя не едет, м/с. */
  get limit(): number {
    return this.breach > 0 ? this.topSpeed : Infinity;
  }

  sync(io: StateIO): void {
    this.armour = io.num(this.armour);
    this.energy = io.int(this.energy);
    this.cooldown.front = io.num(this.cooldown.front);
    this.cooldown.rear = io.num(this.cooldown.rear);
    this.breach = io.num(this.breach);
    this.immune = io.num(this.immune);
    this.slide = io.num(this.slide);
    this.charging = io.num(this.charging);
    this.grip = io.num(this.grip);
    this.pull = io.num(this.pull);
    this.topSpeed = io.num(this.topSpeed);
    this.sinceHurt = io.num(this.sinceHurt);
    this.oilBlock = io.num(this.oilBlock);
  }

  /** Конец такта: таймеры, починка после пробоя и подзарядка. */
  settle(dt: number, events: SimEvent[]): void {
    for (const e of events) if (e.type === "strip") this.addCharge();
    if (events.some((e) => e.type === "lap")) this.lapRepair(events);

    this.cooldown.front = Math.max(0, this.cooldown.front - dt);
    this.cooldown.rear = Math.max(0, this.cooldown.rear - dt);
    this.immune = Math.max(0, this.immune - dt);
    this.slide = Math.max(0, this.slide - dt);
    this.oilBlock = Math.max(0, this.oilBlock - dt);
    this.sinceHurt += dt;
    if (this.breach > 0) {
      this.breach = Math.max(0, this.breach - dt);
      if (this.breach === 0) {
        this.armour = this.maxArmour;
        events.push({ type: "repaired" });
      }
    }

    if (this.energy >= COMBAT.energy.max) {
      this.charging = 0;
      return;
    }
    this.charging += dt;
    if (this.charging >= COMBAT.energy.rechargeSeconds) {
      this.charging = 0;
      this.addCharge();
      events.push({ type: "charge" });
    }
  }
}
