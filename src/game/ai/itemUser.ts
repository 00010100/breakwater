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
  /** Скоро ряд ящиков, из которого бот ещё не брал. */
  row: boolean;
  /** Бот едет первым. */
  first: boolean;
  /** Рядом есть с кем воевать. */
  company: boolean;
  /** Метры до ближайшего соперника, между серединами. */
  nearest: number;
  /** Дорога под колёсами изгибается: столкнуть здесь проще всего. */
  bending: boolean;
  /** Ракета будет рядом как раз тогда, когда бот нажмёт: волна её собьёт. */
  swat: boolean;
  /** Какую долю едущих соперников сейчас возьмёт ЭМИ, 0–1. */
  exposed: number;
}

/** Нитро: столько метров без торможения нужно, чтобы ускорение не пропало перед поворотом. */
const CLEAR = { charge: 50, full: 70 } as const;
/** Ближе этого волна бьёт почти в полную силу, метры. */
const SHOVE_FROM = 5.5;
/** ЭМИ достаёт всех, но жать его сразу после подбора незачем, секунды. */
const JAM_AFTER = { charge: 1.5, full: 0.6 } as const;
/** Что сделать с предметом. */
export type Move = "use" | "dump";

/** Держать предмет дольше незачем: слот пора освободить под следующий, секунды. */
const HOLD_SECONDS = 14;
/** Предмет пролежал столько без толку — перед новым рядом слот лучше освободить, секунды. */
const STALE = { charge: 9, full: 5 } as const;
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

  /** Раз в dt секунд. null — пока держать. */
  think(self: Racer, dt: number, outlook: Outlook): Move | null {
    const { fighter } = self;
    if (fighter.item === null) {
      this.held = 0;
      return null;
    }
    if (this.held === 0) this.whim = WHIM[0] + this.random() * (WHIM[1] - WHIM[0]);
    this.held += dt;
    // Простой бот жмёт и на ремкомплект, который сейчас не сработает, а место для ящика не готовит.
    if (this.plan === "line") return this.held >= this.whim && !self.itemDenial() ? "use" : null;
    if (!self.itemDenial() && this.wants(self, outlook, this.plan)) return "use";
    return outlook.row && this.held >= STALE[this.plan] ? this.clear(self, outlook.first) : null;
  }

  /** Перед рядом слот занят: что даёт толк и так, применить, остальное выбросить. Что будет в ящике, бот не знает. */
  private clear(self: Racer, first: boolean): Move | null {
    const { fighter } = self;
    switch (fighter.item) {
      // Лидеру щит нужнее нового ящика.
      case "shield":
        return this.plan === "full" && first ? null : "use";
      case "nitro":
      case "frenzy":
        return self.itemDenial() || fighter.breach > 0 ? null : "use";
      case "interceptor":
        // Впереди никого: лидеру он ни к чему.
        return self.itemDenial() || !first ? null : "dump";
      default:
        return "dump";
    }
  }

  private wants(self: Racer, outlook: Outlook, plan: "charge" | "full"): boolean {
    const { fighter } = self;
    const overdue = this.held >= HOLD_SECONDS && outlook.company;
    switch (fighter.item) {
      case "nitro":
        return overdue || (outlook.clear >= CLEAR[plan] && fighter.breach === 0);
      case "frenzy":
        // Выйдет в лидеры — потеряет, поэтому долго не ждёт.
        return this.held >= 6 || outlook.struck || (outlook.clear >= CLEAR[plan] && fighter.breach === 0);
      case "shield":
        // Под защитой после пробоя щит ничего не добавит.
        return overdue || (fighter.immune === 0 && (outlook.struck || (plan === "charge" && outlook.aimed)));
      case "repair":
        // Меньше полной прибавки — только если слот пора освободить.
        return overdue || fighter.maxArmour - fighter.armour >= ITEMS.repair.armour;
      case "interceptor": {
        // Летит и вслепую, но толку больше, когда цель уже видна. Сильный не тратит ракету на закрытую.
        const { mark } = self;
        return mark !== null && mark.fighter.immune === 0 && (plan === "charge" || mark.fighter.shield === 0);
      }
      case "emp":
        // Тормозит всех сразу. Сильный отвечает им на прицел, а лидером придерживает: догонять ему некого.
        if (this.held < JAM_AFTER[plan] || outlook.exposed < 0.5) return false;
        return plan === "charge" || outlook.aimed || !outlook.first || overdue;
      case "impulse":
        // Сильный ждёт поворота, где толчок уносит дальше, или сбивает ракету на подлёте.
        return (plan === "full" && outlook.swat) || (outlook.nearest < SHOVE_FROM && (plan === "charge" || outlook.bending || overdue));
      default:
        return false;
    }
  }
}
