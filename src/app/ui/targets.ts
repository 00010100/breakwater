import type { RaceLike } from "../../game/match";
import { type Cause, landed, type SimEvent } from "../../game/sim/types";
import { el, setText } from "./dom";

/** Сколько секунд полоса держится после своего попадания. */
const AFTER_HIT = 1.5;
/** Дробь прилетает залпом: урон зарядов складывается в одно число. */
const SALVO = 0.2;
/** Выше полоса не поднимается: там место, броня и карта, пиксели. */
const CEILING = 74;
/** С какой доли броня считается низкой. */
const LOW = 0.4;

/** Попадание без урона называем по тому, что оно сделало. */
const HARMLESS: Partial<Record<Cause, string>> = { impulse: "Відкинули", emp: "ЕМІ" };

/** Точка над машиной на экране, доли ширины и высоты. null — машина за кадром. */
export type TopOf = (car: number) => { x: number; y: number } | null;

interface Bar {
  root: HTMLElement;
  armour: HTMLElement;
  /** Снятая часть: сначала светлая, потом догоняет остаток. */
  lost: HTMLElement;
  word: HTMLElement;
  since: number;
  damage: number;
  drawn: number;
}

/** Полоса брони над соперником: пока он на прицеле и полторы секунды после попадания. */
export class TargetBars {
  private readonly bars: Bar[];
  private readonly parent: HTMLElement;
  private topOf: TopOf = () => null;

  constructor(parent: HTMLElement, cars: number) {
    this.parent = el("div", "targets", parent);
    this.bars = Array.from({ length: cars }, () => {
      const root = el("div", "target", this.parent);
      const word = el("b", "word", root);
      const gauge = el("div", "gauge", root);
      return { root, word, lost: el("i", "lost", gauge), armour: el("i", "armour", gauge), since: Infinity, damage: 0, drawn: -1 };
    });
  }

  reset(): void {
    for (const bar of this.bars) bar.since = Infinity;
  }

  /** Машина сейчас в кадре: о попадании скажет полоса над ней. */
  sees(car: number): boolean {
    return car >= 0 && this.topOf(car) !== null;
  }

  /** События машины игрока за такт. */
  onEvents(events: readonly SimEvent[], { sim }: RaceLike): void {
    for (const e of events) {
      // Масло брони не трогает, о нём скажет строка с именем.
      if (e.type !== "scored" || (e.cause === "oil" && landed(e.result))) continue;
      const bar = this.bars[sim.racers.findIndex((r) => r.id === e.target)];
      if (!bar) continue;
      bar.damage = e.damage + (bar.since < SALVO ? bar.damage : 0);
      bar.since = 0;
      const taken = bar.damage > 0 ? `−${Math.round(bar.damage)}` : "";
      const text =
        e.result === "blocked" ? "Щит" : e.result === "immune" ? "Захист" : e.result === "breach" ? `${taken} Броню пробито`.trim() : taken || (HARMLESS[e.cause] ?? "");
      setText(bar.word, text);
      bar.root.dataset.result = e.result;
    }
  }

  frame({ sim, player }: RaceLike, frameSeconds: number, topOf: TopOf): void {
    this.topOf = topOf;
    const { innerWidth, innerHeight } = window;
    sim.racers.forEach((racer, i) => {
      const bar = this.bars[i];
      if (!bar) return;
      const { root } = bar;
      const { fighter } = racer;
      bar.since += frameSeconds;
      const part = fighter.breach > 0 ? 0 : fighter.armour / fighter.maxArmour;
      if (part !== bar.drawn) {
        bar.drawn = part;
        bar.armour.style.width = bar.lost.style.width = `${Math.round(part * 100)}%`;
        root.classList.toggle("low", part <= LOW);
      }
      const hit = bar.since < AFTER_HIT;
      const at = racer !== player && racer.race.finish === null && (hit || player.aim?.target === racer || player.mark === racer) ? topOf(i) : null;
      root.classList.toggle("on", at !== null);
      root.classList.toggle("hit", hit);
      if (at) root.style.transform = `translate(${Math.round(at.x * innerWidth)}px, ${Math.round(Math.max(CEILING, at.y * innerHeight))}px) translate(-50%, -100%)`;
    });
  }
}
