import { ITEMS } from "../content/items";
import type { Plan } from "../content/rivals";
import type { Racer } from "../sim/racer";
import type { Random } from "./random";

/** Что бот видит, когда решает, пора ли применить предмет. */
export interface Outlook {
  /** Сколько метров впереди можно не тормозить. */
  clear: number;
  /** Кто-то держит бота на прицеле готовой ракеты. */
  aimed: boolean;
  /** Ракета уже летит в бота или впереди ловушка, которую не объехать. */
  struck: boolean;
  /** Рядом есть с кем воевать. */
  company: boolean;
  /** Метры до ближайшего соперника, между серединами. */
  nearest: number;
  /** Дорога под колёсами изгибается: столкнуть здесь проще всего. */
  bending: boolean;
}

/** Нитро: столько метров без торможения нужно, чтобы ускорение не пропало перед поворотом. */
const CLEAR = { charge: 50, full: 70 } as const;
/** Ближе этого импульс толкает почти в полную силу, метры. */
const SHOVE_FROM = 5;
/** А ЭМИ достаёт с запасом отсюда. */
const JAM_FROM = 8;
/** Держать предмет дольше незачем: слот пора освободить под следующий, секунды. */
const HOLD_SECONDS = 14;
/** Простой бот нажимает просто через время после подбора, секунды: от и до. */
const WHIM = [1.5, 5] as const;

/**
 * Когда бот применяет предмет. Лёгкий жмёт наугад, средний отвечает на прицел и
 * ждёт прямой, сильный тратит щит только на настоящую угрозу.
 */
export class ItemUser {
  private readonly plan: Plan;
  private readonly random: Random;
  private held = 0;
  private whim = 0;

  constructor(plan: Plan, random: Random) {
    this.plan = plan;
    this.random = random;
  }

  /** Раз в dt секунд. true — нажать сейчас. */
  think(self: Racer, dt: number, outlook: Outlook): boolean {
    const { fighter } = self;
    if (fighter.item === null) {
      this.held = 0;
      return false;
    }
    if (this.held === 0) this.whim = WHIM[0] + this.random() * (WHIM[1] - WHIM[0]);
    this.held += dt;
    if (self.itemDenial()) return false;
    if (this.plan === "line") return this.held >= this.whim;
    const overdue = this.held >= HOLD_SECONDS && outlook.company;
    switch (fighter.item) {
      case "nitro":
        return overdue || (outlook.clear >= CLEAR[this.plan] && fighter.breach === 0);
      case "shield":
        // Под защитой после пробоя щит ничего не добавит.
        return overdue || (fighter.immune === 0 && (outlook.struck || (this.plan === "charge" && outlook.aimed)));
      case "repair":
        // Меньше полной прибавки — только если слот пора освободить.
        return overdue || fighter.maxArmour - fighter.armour >= ITEMS.repair.armour;
      case "interceptor": {
        // Летит и вслепую, но толку больше, когда цель уже видна. Сильный не тратит ракету на закрытую.
        const { mark } = self;
        return mark !== null && mark.fighter.immune === 0 && (this.plan === "charge" || mark.fighter.shield === 0);
      }
      case "emp":
        // Сильный глушит того, кто в него целится, средний — любого рядом.
        return outlook.nearest < JAM_FROM && (this.plan === "charge" || outlook.aimed || overdue);
      case "impulse":
        // Сильный ждёт поворота: там толчок уносит дальше.
        return outlook.nearest < SHOVE_FROM && (this.plan === "charge" || outlook.bending || overdue);
    }
  }
}
