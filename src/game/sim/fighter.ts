import { ITEM_IDS, ITEMS, type ItemId } from "../content/items";
import { COMBAT, type Loadout, type OilDef } from "../content/weapons";
import type { StateIO } from "./state";
import type { Denial, HitResult, ModuleSlot, SimEvent } from "./types";

/**
 * Боевое состояние одной машины: заряды, таймеры модулей, предмет, броня и защита.
 * Не знает про физику и других машин. Живёт один заезд.
 */
export class Fighter {
  loadout: Loadout;
  readonly maxArmour: number;
  armour: number;
  energy: number = COMBAT.energy.start;
  /** Сколько секунд осталось до готовности каждого модуля. */
  readonly cooldown: Record<ModuleSlot, number> = { front: 0, rear: 0 };
  /** Сколько ещё секунд мотор тянет слабо после пробоя. */
  breach = 0;
  /** Сколько ещё секунд действует защита. */
  immune = 0;
  /** Сколько ещё секунд машина скользит на масле. */
  slide = 0;
  /** Что лежит в третьем слоте. */
  item: ItemId | null = null;
  /** Сколько ещё секунд работают нитро и щит. */
  nitro = 0;
  shield = 0;
  /** Сколько ещё секунд оружие отключено чужим ЭМИ. */
  jam = 0;
  /** Сколько ещё секунд длится «Шаленство», и сколько после него возвращается обычный предел. */
  frenzy = 0;
  private calming = 0;

  /** Секунд накоплено до следующего заряда. */
  private charging = 0;
  private grip = 1;
  private pull = 1;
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
  denial(slot: ModuleSlot): Denial | null {
    if (this.jam > 0) return "jammed";
    if (this.cooldown[slot] > 0) return "cooldown";
    return this.energy < 1 ? "energy" : null;
  }

  spend(slot: ModuleSlot): void {
    this.energy -= 1;
    this.cooldown[slot] = this.loadout[slot].cooldown;
  }

  /** Почему предмет сейчас не сработает. null — сработает. */
  itemDenial(): Denial | null {
    if (this.item === "repair") {
      if (this.breach > 0) return "breach";
      if (this.armour >= this.maxArmour) return "full";
    }
    return this.item === null ? "empty" : null;
  }

  /** Применить предмет: слот сразу свободен. Что он делает с другими машинами, решает Arsenal. */
  useItem(events: SimEvent[]): ItemId {
    const item = this.item!;
    this.item = null;
    if (item === "nitro") this.nitro = ITEMS.nitro.seconds;
    if (item === "shield") this.shield = ITEMS.shield.seconds;
    if (item === "frenzy") {
      this.frenzy = ITEMS.frenzy.seconds;
      this.slide = 0;
      this.jam = 0;
    }
    if (item === "repair") events.push({ type: "patched", armour: this.repair(ITEMS.repair.armour) });
    return item;
  }

  /** Защита от одного воздействия: щит на этом кончается, а в «Шаленстві» не тратится. null — защиты нет. */
  guard(): "immune" | "blocked" | null {
    if (this.immune > 0 || this.frenzy > 0) return "immune";
    if (this.shield === 0) return null;
    this.shield = 0;
    return "blocked";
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
  hit(damage: number): { result: HitResult; keep: number } {
    const guard = this.guard();
    if (guard) return { result: guard, keep: 1 };
    // Несколько попаданий подряд тормозят как одно.
    const slowed = this.sinceHurt < COMBAT.hit.gap;
    this.sinceHurt = 0;
    this.armour = Math.max(0, this.armour - damage);
    if (this.armour > 0) return { result: "hit", keep: slowed ? 1 : COMBAT.hit.speed };
    const { breach } = COMBAT;
    this.breach = breach.seconds;
    this.immune = breach.immunity;
    this.slide = 0;
    // Толчок от попадания, которое было только что, уже входит в эти 45 %.
    return { result: "breach", keep: slowed ? breach.speed / COMBAT.hit.speed : breach.speed };
  }

  /** Наехала на масло. null — масло сейчас не действует. */
  slip(oil: OilDef): HitResult | null {
    if (this.immune > 0 || this.frenzy > 0 || this.oilBlock > 0) return null;
    if (this.guard()) return "blocked";
    this.grip = oil.grip;
    this.pull = oil.thrust;
    this.slide = oil.slide;
    this.oilBlock = oil.block;
    return "hit";
  }

  /** Доля бокового сцепления: на масле шины держат хуже. */
  get tyreGrip(): number {
    return this.slide > 0 ? this.grip : 1;
  }

  /** Насколько «Шаленство» сейчас в силе: 1, а в конце плавно к нулю. */
  get rage(): number {
    return this.frenzy > 0 ? 1 : this.calming / ITEMS.frenzy.fade;
  }

  /** Сопротивление воздуха в «Шаленстві»: при его тяге предел скорости выше ровно в top раз. */
  get air(): number {
    const { thrust, top } = ITEMS.frenzy;
    return 1 + (thrust / (top * top) - 1) * this.rage;
  }

  /**
   * Доля тяги: мотор слабеет после пробоя, в масле ведущие колёса буксуют, а
   * нитро и «Шаленство» добавляют к тому, что есть. Из них двоих действует большее.
   */
  get thrust(): number {
    const boost = Math.max(this.nitro > 0 ? ITEMS.nitro.thrust : 1, 1 + (ITEMS.frenzy.thrust - 1) * this.rage);
    return boost * Math.min(this.breach > 0 ? COMBAT.breach.thrust : 1, this.slide > 0 ? this.pull : 1);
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
    this.sinceHurt = io.num(this.sinceHurt);
    this.oilBlock = io.num(this.oilBlock);
    this.item = ITEM_IDS[io.int(this.item === null ? ITEM_IDS.length : ITEM_IDS.indexOf(this.item))] ?? null;
    this.nitro = io.num(this.nitro);
    this.shield = io.num(this.shield);
    this.jam = io.num(this.jam);
    this.frenzy = io.num(this.frenzy);
    this.calming = io.num(this.calming);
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
    this.nitro = Math.max(0, this.nitro - dt);
    this.shield = Math.max(0, this.shield - dt);
    this.jam = Math.max(0, this.jam - dt);
    this.calming = Math.max(0, this.calming - dt);
    if (this.frenzy > 0) {
      this.frenzy = Math.max(0, this.frenzy - dt);
      if (this.frenzy === 0) {
        this.calming = ITEMS.frenzy.fade;
        events.push({ type: "calmed" });
      }
    }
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
