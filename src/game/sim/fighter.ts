import { ITEM_IDS, ITEMS, type ItemId } from "../content/items";
import { COMBAT, type Drag, type Loadout, type OilDef } from "../content/weapons";
import type { StateIO } from "./state";
import type { Denial, HitResult, ModuleSlot, SimEvent } from "./types";

/** Во сколько раз мотор тянет и во сколько раз меняется предел скорости. */
export interface Push {
  thrust: number;
  top: number;
}
const CALM: Push = { thrust: 1, top: 1 };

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
  /** Сколько ещё секунд масло уводит нос, и с какой скоростью, рад/с. Плюс — вправо. */
  twist = 0;
  private spin = 0;
  /** Сколько ещё секунд мотор тянет слабее после мины или масла. */
  drag = 0;
  private pull = 1;
  /** Что лежит в третьем слоте. */
  item: ItemId | null = null;
  /** Сколько ещё секунд работают нитро и щит. */
  nitro = 0;
  shield = 0;
  /** Сколько ещё секунд чужой ЭМИ держит скорость, молчит оружие и не берёт новый разряд. */
  emp = 0;
  jam = 0;
  grounded = 0;
  /** Сколько ещё секунд длится «Шаленство», и сколько после него возвращается обычный предел. */
  frenzy = 0;
  private calming = 0;

  /** Секунд накоплено до следующего заряда. */
  private charging = 0;
  private grip = 1;
  private fade = 0;
  /** Сколько секунд назад машина получила урон. */
  sinceHurt = Infinity;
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
      this.twist = 0;
      this.drag = 0;
      this.jam = 0;
      this.emp = 0;
    }
    if (item === "repair") events.push({ type: "patched", armour: this.repair(ITEMS.repair.armour) });
    return item;
  }

  /** Чем машина сейчас закрыта от одного воздействия. null — ничем. */
  get cover(): "immune" | "blocked" | null {
    if (this.immune > 0 || this.frenzy > 0) return "immune";
    return this.shield > 0 ? "blocked" : null;
  }

  /** Защититься от воздействия: щит на этом кончается, а в «Шаленстві» не тратится. */
  guard(): "immune" | "blocked" | null {
    const { cover } = this;
    if (cover === "blocked") this.shield = 0;
    return cover;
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

  /** Попадание. drag — как оно тормозит, если броня выдержит. keep — какая доля хода остаётся сразу. */
  hit(damage: number, drag?: Drag): { result: HitResult; keep: number } {
    const guard = this.guard();
    if (guard) return { result: guard, keep: 1 };
    this.sinceHurt = 0;
    this.armour = Math.max(0, this.armour - damage);
    if (this.armour > 0) {
      if (drag) this.hold(drag);
      return { result: "hit", keep: drag?.keep ?? COMBAT.hit.speed };
    }
    // Пробой сильнее любого другого штрафа и заменяет их все.
    const { breach } = COMBAT;
    this.breach = breach.seconds;
    this.immune = breach.immunity;
    this.drag = 0;
    this.slide = 0;
    this.twist = 0;
    return { result: "breach", keep: breach.speed };
  }

  /** Мотор слабеет. Если он уже слаб, действует более сильное и более долгое. */
  private hold({ thrust, seconds }: Drag): void {
    this.pull = this.drag > 0 ? Math.min(this.pull, thrust) : thrust;
    this.drag = Math.max(this.drag, seconds);
  }

  /** Наехала на масло. null — масло сейчас не действует. */
  slip(oil: OilDef): HitResult | null {
    if (this.immune > 0 || this.frenzy > 0 || this.oilBlock > 0) return null;
    if (this.guard()) return "blocked";
    this.hold(oil.drag);
    this.grip = oil.grip;
    this.fade = oil.fade;
    this.slide = oil.slide;
    this.oilBlock = oil.block;
    return "hit";
  }

  /** Масло уводит нос: на angle радиан за seconds секунд. */
  turn(angle: number, seconds: number): void {
    this.twist = seconds;
    this.spin = angle / seconds;
  }

  /** Разряд ЭМИ прошёл. */
  short(): void {
    this.emp = ITEMS.emp.seconds;
    this.jam = ITEMS.emp.lock;
  }

  /** Доля бокового сцепления: на масле шины держат хуже, а под конец сцепление плавно возвращается. */
  get tyreGrip(): number {
    return this.slide > 0 ? 1 + (this.grip - 1) * Math.min(1, this.slide / this.fade) : 1;
  }

  /** С какой скоростью масло сейчас уводит нос, рад/с. */
  get swerve(): number {
    return this.twist > 0 ? this.spin : 0;
  }

  /** Насколько «Шаленство» сейчас в силе: 1, а в конце плавно к нулю. */
  get rage(): number {
    return this.frenzy > 0 ? 1 : this.calming / ITEMS.frenzy.fade;
  }

  /** Ускорение: из нитро, «Шаленства» и дрифта extra действует сильнейшее, они не складываются. */
  private boost(extra: Push): Push {
    const { nitro, frenzy } = ITEMS;
    const calm = this.rage;
    return {
      thrust: Math.max(extra.thrust, this.nitro > 0 ? nitro.thrust : 1, 1 + (frenzy.thrust - 1) * calm),
      top: Math.max(extra.top, this.nitro > 0 ? nitro.top : 1, 1 + (frenzy.top - 1) * calm),
    };
  }

  /** Замедление: из пробоя, мины с маслом и ЭМИ действует сильнейшее, они тоже не складываются. */
  private get burden(): Push {
    // Слабый мотор сам опускает предел: сопротивление воздуха растёт как квадрат скорости.
    const thrust = Math.min(this.breach > 0 ? COMBAT.breach.thrust : 1, this.drag > 0 ? this.pull : 1);
    const top = Math.sqrt(thrust);
    return this.emp > 0 ? { thrust: Math.min(thrust, ITEMS.emp.thrust), top: Math.min(top, ITEMS.emp.top) } : { thrust, top };
  }

  /** Во сколько раз бой меняет тягу и предел скорости. extra — ускорение после дрифта. */
  push(extra: Push = CALM): Push {
    const boost = this.boost(extra);
    const burden = this.burden;
    return { thrust: boost.thrust * burden.thrust, top: boost.top * burden.top };
  }

  sync(io: StateIO): void {
    this.armour = io.num(this.armour);
    this.energy = io.int(this.energy);
    this.cooldown.front = io.num(this.cooldown.front);
    this.cooldown.rear = io.num(this.cooldown.rear);
    this.breach = io.num(this.breach);
    this.immune = io.num(this.immune);
    this.slide = io.num(this.slide);
    this.twist = io.num(this.twist);
    this.spin = io.num(this.spin);
    this.drag = io.num(this.drag);
    this.pull = io.num(this.pull);
    this.charging = io.num(this.charging);
    this.grip = io.num(this.grip);
    this.fade = io.num(this.fade);
    this.sinceHurt = io.num(this.sinceHurt);
    this.oilBlock = io.num(this.oilBlock);
    this.item = ITEM_IDS[io.int(this.item === null ? ITEM_IDS.length : ITEM_IDS.indexOf(this.item))] ?? null;
    this.nitro = io.num(this.nitro);
    this.shield = io.num(this.shield);
    this.emp = io.num(this.emp);
    this.jam = io.num(this.jam);
    this.grounded = io.num(this.grounded);
    this.frenzy = io.num(this.frenzy);
    this.calming = io.num(this.calming);
  }

  /** Конец такта: таймеры, починка после пробоя и подзарядка. */
  settle(dt: number, events: SimEvent[]): void {
    for (const e of events) if (e.type === "strip") this.addCharge();
    if (events.some((e) => e.type === "lap")) this.lapRepair(events);

    const down = (left: number) => Math.max(0, left - dt);
    this.cooldown.front = down(this.cooldown.front);
    this.cooldown.rear = down(this.cooldown.rear);
    this.immune = down(this.immune);
    this.slide = down(this.slide);
    this.twist = down(this.twist);
    this.drag = down(this.drag);
    this.oilBlock = down(this.oilBlock);
    this.nitro = down(this.nitro);
    this.shield = down(this.shield);
    this.emp = down(this.emp);
    this.jam = down(this.jam);
    this.grounded = down(this.grounded);
    this.calming = down(this.calming);
    if (this.frenzy > 0) {
      this.frenzy = down(this.frenzy);
      if (this.frenzy === 0) {
        this.calming = ITEMS.frenzy.fade;
        events.push({ type: "calmed" });
      }
    }
    this.sinceHurt += dt;
    if (this.breach > 0) {
      this.breach = down(this.breach);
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
