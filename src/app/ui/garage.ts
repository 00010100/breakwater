import { CARS, type CarId, carOf } from "../../game/content/cars";
import { MINE_AFTER_RACES, PRICES } from "../../game/content/economy";
import { LIVERIES, type LiveryId, type PaintId, PAINTS } from "../../game/content/paints";
import { MAX_LEVEL, PART_IDS, type PartId } from "../../game/content/upgrades";
import { MODULE_IDS, type ModuleId } from "../../game/content/weapons";
import type { Challenge } from "../../online/protocol";
import type { Profile } from "../profile";
import { button, el, icon, setText } from "./dom";
import { cssColor } from "./format";
import { fillPurse, fillStart, type Mode, purse, startButton } from "./home";
import { ICONS } from "./icons";
import type { MenuActions } from "./menu";
import { ALT, armourText, CAR_TEXT, MODULE_NAME, MODULE_TEXT, moduleEffect, PART_ICON, PART_NAME, partEffect, roman } from "./words";

export type GarageTab = "weapons" | "car" | "look";
const TAB_NAME: Record<GarageTab, string> = { weapons: "Зброя", car: "Авто", look: "Вигляд" };
const TABS = ["weapons", "car", "look"] as const;

/** Кнопка с ценой: гайка и число, а если платить не за что — слово. */
class PriceButton {
  readonly root: HTMLButtonElement;
  private readonly text: HTMLElement;

  constructor(parent: HTMLElement, onClick: () => void) {
    this.root = button("price", parent, "", onClick);
    icon(ICONS.nut, this.root);
    this.text = el("b", "", this.root);
  }

  /** price: null — покупать нечего, 0 — бесплатно в режиме свободного выбора. */
  set(price: number | null, canPay: boolean, label: string): void {
    this.root.classList.toggle("on", price !== null);
    this.root.classList.toggle("free", price === 0);
    this.root.classList.toggle("poor", !canPay);
    setText(this.text, price === 0 ? "Змінити" : String(price ?? ""));
    this.root.setAttribute("aria-label", price ? `${label}: ${price} кредитів` : label);
  }
}

/** Три деления уровня. */
class Pips {
  private readonly cells: HTMLElement[];

  constructor(parent: HTMLElement) {
    const root = el("div", "pips", parent);
    this.cells = Array.from({ length: MAX_LEVEL }, () => el("i", "", root));
  }

  set(level: number): void {
    this.cells.forEach((cell, i) => cell.classList.toggle("on", i < level));
  }
}

/** Панель гаража: оружие, машина с деталями и внешний вид. */
export class GarageDeck {
  readonly root: HTMLElement;
  private readonly tag: HTMLElement;
  private readonly tabs: Record<GarageTab, HTMLButtonElement>;
  private readonly panes: Record<GarageTab, HTMLElement>;
  private readonly wallet: HTMLElement;
  private readonly cards = new Map<ModuleId, { root: HTMLElement; badge: HTMLElement; pips: Pips }>();
  private readonly detail: { title: HTMLElement; text: HTMLElement; effect: HTMLElement; price: PriceButton; alt: HTMLButtonElement };
  private readonly chassis: { name: HTMLElement; facts: HTMLElement; state: HTMLElement; price: PriceButton };
  private readonly parts = new Map<PartId, { effect: HTMLElement; pips: Pips; price: PriceButton }>();
  private readonly paints = new Map<PaintId, HTMLElement>();
  private readonly liveries = new Map<LiveryId, { root: HTMLElement; badge: HTMLElement }>();
  private readonly go: HTMLElement;
  private readonly actions: MenuActions;
  private tab: GarageTab = "weapons";
  /** Модуль, о котором рассказывает нижняя карточка. */
  picked: ModuleId = "rocket";

  constructor(screen: HTMLElement, actions: MenuActions) {
    this.actions = actions;
    const tags = el("div", "tags", screen);
    const back = button("back", tags, "", actions.home);
    back.setAttribute("aria-label", "Назад");
    icon(ICONS.back, back);
    el("div", "tag", tags, "Гараж");
    this.tag = el("div", "tag name", tags);

    this.root = el("div", "deck", screen);
    const tabs = el("div", "tabs", this.root);
    const tab = (id: GarageTab) => button("tab", tabs, TAB_NAME[id], () => this.showTab(id));
    this.tabs = { weapons: tab("weapons"), car: tab("car"), look: tab("look") };
    this.wallet = purse(tabs);
    const pane = () => el("div", "pane", this.root);
    this.panes = { weapons: pane(), car: pane(), look: pane() };
    this.detail = this.buildWeapons(this.panes.weapons);
    this.chassis = this.buildCar(this.panes.car);
    this.buildLook(this.panes.look);
    this.go = startButton(this.root, actions.race);
    this.showTab("weapons", false);
  }

  private buildWeapons(pane: HTMLElement): GarageDeck["detail"] {
    const grid = el("div", "modules", pane);
    for (const id of MODULE_IDS) {
      const root = button("card", grid, "", () => this.actions.pickModule(id));
      icon(ICONS[id], root);
      el("span", "title", root, MODULE_NAME[id]);
      const badge = el("span", "badge", root);
      this.cards.set(id, { root, badge, pips: new Pips(root) });
    }
    const box = el("div", "detail", pane);
    const words = el("div", "words", box);
    const title = el("div", "title", words);
    const text = el("div", "text", words);
    const effect = el("div", "text effect", words);
    const side = el("div", "side", box);
    const price = new PriceButton(side, () => this.actions.upgradeModule(this.picked));
    const alt = button("price alt", side, "", () => this.actions.toggleAlt(this.picked));
    return { title, text, effect, price, alt };
  }

  private buildCar(pane: HTMLElement): GarageDeck["chassis"] {
    const box = el("div", "chassis", pane);
    const step = (by: number, svg: string, label: string) => {
      const node = button("step", box, "", () => this.actions.stepCar(by));
      node.setAttribute("aria-label", label);
      icon(svg, node);
    };
    step(-1, ICONS.back, "Попередня машина");
    const words = el("div", "words", box);
    const name = el("div", "title", words);
    const facts = el("div", "text", words);
    const state = el("div", "text state", words);
    const price = new PriceButton(box, () => this.actions.buyCar());
    step(1, ICONS.next, "Наступна машина");
    for (const id of PART_IDS) {
      const row = el("div", "part", pane);
      icon(ICONS[PART_ICON[id]], row);
      const about = el("div", "words", row);
      const head = el("div", "head", about);
      el("div", "title", head, PART_NAME[id]);
      const pips = new Pips(head);
      const effect = el("div", "text", about);
      this.parts.set(id, { effect, pips, price: new PriceButton(row, () => this.actions.upgradePart(id)) });
    }
    return { name, facts, state, price };
  }

  private buildLook(pane: HTMLElement): void {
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
    el("div", "caption", pane, "Ліврея");
    const list = el("div", "modules", pane);
    for (const { id, name } of LIVERIES) {
      const root = button("card", list, "", () => this.actions.chooseLivery(id));
      icon(id === "port" ? ICONS.cup : ICONS.check, root);
      el("span", "title", root, name);
      this.liveries.set(id, { root, badge: el("span", "badge", root) });
    }
  }

  showTab(id: GarageTab, tell = true): void {
    this.tab = id;
    for (const key of TABS) {
      this.tabs[key].classList.toggle("on", key === id);
      this.panes[key].classList.toggle("on", key === id);
    }
    if (tell) this.actions.tab(id);
  }

  get shown(): GarageTab {
    return this.tab;
  }

  /** viewed — машина на подиуме: её может ещё не быть у игрока. */
  sync(profile: Profile, viewed: CarId, mode: Mode, challenge: Challenge | null): void {
    const { data } = profile;
    fillPurse(this.wallet, profile);
    fillStart(this.go, profile, mode, challenge);
    setText(this.tag, `${carOf(viewed).name} · броня ${armourText(carOf(viewed), profile.levels(viewed)).total}`);
    this.syncWeapons(profile);
    this.syncCar(profile, viewed);
    for (const [id, root] of this.paints) {
      root.classList.toggle("on", id === data.paint);
      root.setAttribute("aria-pressed", String(id === data.paint));
    }
    for (const [id, { root, badge }] of this.liveries) {
      const own = data.liveries.includes(id);
      const on = own && id === data.livery;
      root.classList.toggle("on", on);
      root.classList.toggle("locked", !own);
      setText(badge, on ? "Обрано" : own ? "Обрати" : "Виграй кубок");
    }
  }

  private syncWeapons(profile: Profile): void {
    for (const [id, { root, badge, pips }] of this.cards) {
      const own = profile.module(id);
      const on = profile.isFitted(id);
      root.classList.toggle("on", on);
      root.classList.toggle("picked", id === this.picked);
      root.classList.toggle("locked", !own);
      root.setAttribute("aria-pressed", String(on));
      pips.set(own?.level ?? 0);
      setText(badge, on ? "Стоїть" : own ? "Обрати" : id === "mine" ? `Гонок: ${profile.data.races}/${MINE_AFTER_RACES}` : String(PRICES.shotgun));
    }
    const { picked: id, detail } = this;
    const own = profile.module(id);
    const full = own?.level === MAX_LEVEL;
    setText(detail.title, `${MODULE_NAME[id]}${own ? ` ${roman(own.level)}` : ""}`);
    setText(detail.text, own?.alt ? `${ALT[id].name}: ${ALT[id].text}.` : MODULE_TEXT[id]);
    setText(detail.effect, own ? moduleEffect(id, own.level) : id === "mine" ? `Відкриється після ${MINE_AFTER_RACES} гонок` : "Передній модуль замість ракети");
    const price = own ? profile.modulePrice(id) : id === "shotgun" ? PRICES.shotgun : null;
    detail.price.set(price, price === null || profile.canPay(price), `${own ? "Покращити" : "Купити"}: ${MODULE_NAME[id]}`);
    detail.alt.classList.toggle("on", full);
    detail.alt.classList.toggle("chosen", own?.alt === true);
    setText(detail.alt, own?.alt ? "Звичайна" : ALT[id].name);
  }

  private syncCar(profile: Profile, viewed: CarId): void {
    const def = carOf(viewed);
    const own = profile.ownsCar(viewed);
    const { chassis } = this;
    setText(chassis.name, def.name);
    const armour = armourText(def, profile.levels(viewed));
    setText(chassis.facts, `${Math.round(def.maxSpeed * 3.6)} км/год · броня ${armour.total}${armour.parts && ` (${armour.parts})`}`);
    setText(chassis.state, CAR_TEXT[viewed]);
    chassis.price.set(own ? null : PRICES.car, profile.canPay(PRICES.car), `Купити: ${def.name}`);
    const levels = profile.levels(viewed);
    for (const [id, { effect, pips, price }] of this.parts) {
      setText(effect, partEffect(def, levels, id));
      pips.set(levels[id]);
      const next = profile.partPrice(id, viewed);
      price.set(next, next === null || profile.canPay(next), `Покращити: ${PART_NAME[id]}`);
    }
  }
}

/** Соседняя машина в списке, по кругу. */
export const carBeside = (id: CarId, by: number): CarId =>
  CARS[(CARS.findIndex((c) => c.id === id) + by + CARS.length) % CARS.length].id;
