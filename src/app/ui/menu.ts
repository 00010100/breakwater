import { SHERSHEN } from "../../game/content/cars";
import { PAINTS, type PaintId } from "../../game/content/paints";
import { COMBAT, ROCKET, type TrapId, TRAPS } from "../../game/content/weapons";
import type { Track } from "../../game/sim/track";
import type { Place } from "../session";
import type { Settings } from "../settings";
import { bars, button, el, icon, setText } from "./dom";
import { cssColor } from "./format";
import { ICONS } from "./icons";
import { MiniMap } from "./minimap";

export type GarageTab = "weapons" | "body";

export const TRAP_NAME: Record<TrapId, string> = { oil: "Мастило", mine: "Міна" };
const TRAP_TEXT: Record<TrapId, string> = {
  oil: `Слизька пляма на ${TRAPS.oil.life} секунд. У повороті суперника зносить.`,
  mine: `Чекає на дорозі ${TRAPS.mine.life} секунд. Вибух знімає ${TRAPS.mine.damage} броні.`,
};

export interface MenuActions {
  race(): void;
  garage(): void;
  home(): void;
  chooseTrap(trap: TrapId): void;
  choosePaint(paint: PaintId): void;
  tab(tab: GarageTab): void;
  settings(): void;
}

/** Главный экран и гараж поверх трёхмерной машины. */
export class Menu {
  private readonly home: HTMLElement;
  private readonly garage: HTMLElement;
  private readonly decks: Record<"home" | "garage", HTMLElement>;
  private readonly fitted: HTMLElement;
  private readonly fittedIcon: HTMLElement;
  private readonly tabs: Record<GarageTab, HTMLButtonElement>;
  private readonly panes: Record<GarageTab, HTMLElement>;
  private readonly traps = new Map<TrapId, { root: HTMLElement; badge: HTMLElement }>();
  private readonly paints = new Map<PaintId, HTMLElement>();
  private readonly actions: MenuActions;

  constructor(parent: HTMLElement, track: Track, laps: number, cars: number, actions: MenuActions) {
    this.actions = actions;

    // Главный экран.
    this.home = el("div", "screen home", parent);
    const brand = el("div", "brand", this.home);
    el("div", "logo", brand, "BREAKWATER");
    el("div", "motto", brand, "Портові перегони");
    const front = el("div", "deck", this.home);
    const card = el("div", "track", front);
    new MiniMap(card, track);
    const about = el("div", "about", card);
    el("div", "title", about, track.def.name);
    el("div", "facts", about, `${laps} кола · ${cars} машини`);
    el("div", "facts", about, `${Math.round(track.main.length)} м, асфальт`);
    const fit = button("fit", front, "", actions.garage);
    fit.setAttribute("aria-label", "Озброєння: відкрити гараж");
    for (const [svg, name] of [[ICONS.rocket, "Ракета"], [ICONS.oil, TRAP_NAME.oil]] as const) {
      const item = el("span", "item", fit);
      icon(svg, item);
      el("span", "", item, name);
    }
    const last = fit.lastElementChild as HTMLElement;
    this.fittedIcon = last.firstElementChild as HTMLElement;
    this.fitted = last.lastElementChild as HTMLElement;
    const row = el("div", "row", front);
    button("second", row, "Гараж", actions.garage);
    button("second small", row, "Налаштування", actions.settings);
    this.start(front);

    // Гараж.
    this.garage = el("div", "screen garage", parent);
    const tags = el("div", "tags", this.garage);
    const back = button("back", tags, "", actions.home);
    back.setAttribute("aria-label", "Назад");
    icon(ICONS.back, back);
    el("div", "tag", tags, "Гараж");
    el("div", "tag name", tags, SHERSHEN.name);
    bars(tags);
    const deck = el("div", "deck", this.garage);
    const tabs = el("div", "tabs", deck);
    const tab = (id: GarageTab, text: string) => button("tab", tabs, text, () => this.showTab(id));
    this.tabs = { weapons: tab("weapons", "Зброя"), body: tab("body", "Авто") };
    this.panes = { weapons: el("div", "pane", deck), body: el("div", "pane", deck) };
    this.buildWeapons(this.panes.weapons);
    this.buildBody(this.panes.body);
    this.start(deck);

    this.decks = { home: front, garage: deck };
    this.showTab("weapons", false);
  }

  private start(parent: HTMLElement): void {
    const go = button("go main", parent, "", this.actions.race);
    el("span", "", go, "До заїзду");
    bars(go);
  }

  private buildWeapons(pane: HTMLElement): void {
    const slot = el("div", "slot", pane);
    icon(ICONS.rocket, slot);
    const text = el("div", "words", slot);
    el("div", "title", text, "Ракета");
    el("div", "text", text, `Летить прямо на ${ROCKET.range} м, знімає ${ROCKET.damage} броні.`);
    el("div", "caption", pane, "Задня пастка: обери одну");
    const choices = el("div", "choices", pane);
    for (const id of ["oil", "mine"] as const) {
      const root = button("card", choices, "", () => this.actions.chooseTrap(id));
      root.dataset.trap = id;
      icon(ICONS[id], root);
      el("span", "title", root, TRAP_NAME[id]);
      el("span", "text", root, TRAP_TEXT[id]);
      this.traps.set(id, { root, badge: el("span", "badge", root) });
    }
  }

  private buildBody(pane: HTMLElement): void {
    el("div", "caption", pane, "Колір");
    const paints = el("div", "paints", pane);
    for (const p of PAINTS) {
      const root = button("paint", paints, "", () => this.actions.choosePaint(p.id));
      root.style.setProperty("--paint", cssColor(p.color));
      root.setAttribute("aria-label", p.name);
      root.title = p.name;
      icon(ICONS.check, root);
      this.paints.set(p.id, root);
    }
    el("div", "caption", pane, "Характеристики");
    const facts: [string, string, number][] = [
      ["Швидкість", `${Math.round(SHERSHEN.maxSpeed * 3.6)} км/год`, SHERSHEN.maxSpeed / 36],
      ["Розгін 0–80", "3,2 с", 0.8],
      ["Броня", String(SHERSHEN.armour), SHERSHEN.armour / 140],
      ["Заряди", String(COMBAT.energy.max), 1],
    ];
    for (const [name, value, part] of facts) {
      const line = el("div", "stat", pane);
      el("span", "", line, name);
      const bar = el("div", "bar", line);
      el("div", "fill", bar).style.width = `${Math.round(part * 100)}%`;
      el("b", "", line, value);
    }
  }

  showTab(id: GarageTab, tell = true): void {
    for (const key of ["weapons", "body"] as const) {
      this.tabs[key].classList.toggle("on", key === id);
      this.panes[key].classList.toggle("on", key === id);
    }
    if (tell) this.actions.tab(id);
  }

  show(place: Place): void {
    this.home.classList.toggle("on", place === "home");
    this.garage.classList.toggle("on", place === "garage");
  }

  sync(s: Settings): void {
    this.fittedIcon.innerHTML = ICONS[s.trap];
    setText(this.fitted, TRAP_NAME[s.trap]);
    for (const [id, { root, badge }] of this.traps) {
      const on = id === s.trap;
      root.classList.toggle("on", on);
      root.setAttribute("aria-pressed", String(on));
      setText(badge, on ? "Встановлено" : "Поставити");
    }
    for (const [id, root] of this.paints) {
      root.classList.toggle("on", id === s.paint);
      root.setAttribute("aria-pressed", String(id === s.paint));
    }
  }

  /** Сколько пикселей справа и снизу закрывает панель: машина встаёт в свободную часть. */
  insets(place: Place): { right: number; bottom: number } {
    if (place === "race") return { right: 0, bottom: 0 };
    const r = this.decks[place].getBoundingClientRect();
    if (r.width === 0) return { right: 0, bottom: 0 };
    const wide = window.innerWidth > window.innerHeight;
    return wide ? { right: window.innerWidth - r.left, bottom: 0 } : { right: 0, bottom: window.innerHeight - r.top };
  }
}
