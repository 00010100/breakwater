import type { RaceLike } from "../../game/match";
import { ITEMS } from "../../game/content/items";
import { TRAPS } from "../../game/content/weapons";
import type { Fighter } from "../../game/sim/fighter";
import type { Racer } from "../../game/sim/racer";
import { firstDeck, type Track } from "../../game/sim/track";
import { type Cause, landed, type SimEvent } from "../../game/sim/types";
import { el, setText } from "./dom";
import { ICONS, type IconName } from "./icons";
import { type Box, NO_SCREEN, type ScreenView } from "./screen";

/** Сколько секунд полоса держится после своего попадания. */
const AFTER_HIT = 1.5;
/** Дробь прилетает залпом: урон зарядов складывается в одно число. */
const SALVO = 0.2;
/** Выше подпись не поднимается: там место, броня и карта, пиксели. */
const CEILING = 74;
/** С какой доли броня считается низкой. */
const LOW = 0.4;
/** Ближе этого над машиной видны место, имя и что на ней действует, метры. */
const NAMED = 35;
/** Место подписи целиком, пиксели: по нему решаем, не налезают ли соседние. */
const PLATE = { width: 88, height: 24 };
/** Рамка прицела: зазор вокруг машины и наименьший размер, пиксели. */
const FRAME = { gap: 5, least: 26 };

/** Попадание без урона называем по тому, что оно сделало. */
const HARMLESS: Partial<Record<Cause, string>> = { impulse: "Відкинули", emp: "ЕМІ" };

/** Между машинами настил моста: имя и рамка сквозь него не нужны. */
const apart = (track: Track, a: Racer, b: Racer): boolean => track.decks.length > 0 && firstDeck(track, { ...a.car, z: a.car.z + 0.8 }, { ...b.car, z: b.car.z + 0.8 }) !== null;

/** Что сейчас действует на машину и какая часть времени осталась. */
export function effectOf(f: Pick<Fighter, "frenzy" | "shield" | "emp" | "slide" | "nitro">): { icon: IconName; left: number } | null {
  if (f.frenzy > 0) return { icon: "frenzy", left: f.frenzy / ITEMS.frenzy.seconds };
  if (f.shield > 0) return { icon: "shield", left: f.shield / ITEMS.shield.seconds };
  if (f.emp > 0) return { icon: "emp", left: f.emp / ITEMS.emp.seconds };
  if (f.slide > 0) return { icon: "oil", left: f.slide / TRAPS.oil.slide };
  if (f.nitro > 0) return { icon: "nitro", left: f.nitro / ITEMS.nitro.seconds };
  return null;
}

interface Bar {
  root: HTMLElement;
  armour: HTMLElement;
  /** Снятая часть: сначала светлая, потом догоняет остаток. */
  lost: HTMLElement;
  word: HTMLElement;
  place: HTMLElement;
  name: HTMLElement;
  effect: HTMLElement;
  left: HTMLElement;
  since: number;
  damage: number;
  drawn: number;
  shown: string;
}

/**
 * Над соперниками: место и имя вблизи, броня на прицеле и полторы секунды
 * после попадания. Вокруг цели — четыре уголка.
 */
export class TargetBars {
  private readonly bars: Bar[];
  private readonly parent: HTMLElement;
  /** Рамки: цель своей ракеты и та, кого возьмёт перехватчик. */
  private readonly frames: Record<"aim" | "mark", HTMLElement>;
  private screen: ScreenView = NO_SCREEN;

  constructor(parent: HTMLElement, cars: number) {
    this.parent = el("div", "targets", parent);
    const corners = (name: string) => {
      const root = el("div", `lock ${name}`, this.parent);
      for (let i = 0; i < 4; i++) el("i", "", root);
      return root;
    };
    this.frames = { mark: corners("mark"), aim: corners("aim") };
    this.bars = Array.from({ length: cars }, () => {
      const root = el("div", "target", this.parent);
      const word = el("b", "word", root);
      const gauge = el("div", "gauge", root);
      const plate = el("div", "nick", root);
      const place = el("b", "", plate);
      const name = el("span", "", plate);
      const effect = el("i", "icon", plate);
      const left = el("i", "left", plate);
      return { root, word, lost: el("i", "lost", gauge), armour: el("i", "armour", gauge), place, name, effect, left, since: Infinity, damage: 0, drawn: -1, shown: "" };
    });
  }

  reset(): void {
    for (const bar of this.bars) bar.since = Infinity;
  }

  /** Машина сейчас в кадре: о попадании скажет полоса над ней. */
  sees(car: number): boolean {
    return car >= 0 && this.screen.boxOf(car) !== null;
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

  frame({ sim, player, teams }: RaceLike, frameSeconds: number, screen: ScreenView): void {
    this.screen = screen;
    const { innerWidth, innerHeight } = window;
    const seen: { bar: Bar; x: number; y: number; far: number; full: boolean }[] = [];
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
      const watched = hit || player.aim?.target === racer || player.mark === racer;
      const far = Math.hypot(racer.car.x - player.car.x, racer.car.y - player.car.y);
      const box = racer !== player && racer.race.finish === null && (watched || far <= NAMED) && !apart(sim.track, player, racer) ? screen.boxOf(i) : null;
      root.classList.toggle("on", box !== null);
      root.classList.toggle("hit", hit);
      root.classList.toggle("watched", watched);
      if (!box) return;
      setText(bar.place, String(sim.placeOf(racer)));
      setText(bar.name, teams[i].name);
      const effect = effectOf(fighter);
      if ((effect?.icon ?? "") !== bar.shown) {
        bar.shown = effect?.icon ?? "";
        bar.effect.innerHTML = effect ? ICONS[effect.icon] : "";
        root.dataset.effect = bar.shown;
      }
      if (effect) bar.left.style.width = `${Math.round(effect.left * 20) * 5}%`;
      seen.push({ bar, x: Math.round(((box.left + box.right) / 2) * innerWidth), y: Math.round(Math.max(CEILING, box.top * innerHeight)), far, full: far <= NAMED });
    });
    // Ближний соперник подписан целиком, остальные под ним сжимаются до номера.
    seen.sort((a, b) => a.far - b.far);
    seen.forEach(({ bar, x, y, full }, i) => {
      const covered = seen.slice(0, i).some((o) => Math.abs(o.x - x) < PLATE.width && Math.abs(o.y - y) < PLATE.height);
      bar.root.classList.toggle("mini", covered || !full);
      bar.root.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    });
    const at = (racer: Racer | null | undefined) => (racer ? screen.boxOf(sim.racers.indexOf(racer)) : null);
    this.lock(this.frames.aim, at(player.aim?.target), innerWidth, innerHeight);
    this.lock(this.frames.mark, player.mark === player.aim?.target ? null : at(player.mark), innerWidth, innerHeight);
    this.frames.aim.classList.toggle("ready", player.aim !== null && player.fighter.denial("front") === null);
  }

  /** Четыре уголка по габаритам машины на экране. */
  private lock(node: HTMLElement, box: Box | null, w: number, h: number): void {
    node.classList.toggle("on", box !== null);
    if (!box) return;
    const width = Math.max(FRAME.least, (box.right - box.left) * w + 2 * FRAME.gap);
    const height = Math.max(FRAME.least, (box.bottom - box.top) * h + 2 * FRAME.gap);
    const [x, y] = [((box.left + box.right) / 2) * w - width / 2, ((box.top + box.bottom) / 2) * h - height / 2];
    Object.assign(node.style, { width: `${Math.round(width)}px`, height: `${Math.round(height)}px`, transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)` });
  }
}
