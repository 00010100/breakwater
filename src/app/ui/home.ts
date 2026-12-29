import { type TrackId, trackInfo } from "../../game/content/tracks";
import { CUP_POINTS, CUP_TRACKS } from "../../game/cup";
import type { Challenge } from "../../online/protocol";
import type { Profile } from "../profile";
import type { TrackShelf } from "../tracks";
import { button, el, icon, setText, sure } from "./dom";
import { DuelCard } from "./duel";
import { formatTime } from "./format";
import { ICONS } from "./icons";
import type { MenuActions } from "./menu";
import { MiniMap } from "./minimap";
import { MODULE_NAME } from "./words";

/** Во что играем: гонка на выбранной трассе, кубок или заезд на время с вызовом другу. */
export type Mode = "single" | "cup" | "duel";
const MODES: readonly Mode[] = ["single", "cup", "duel"];

interface CupRound {
  root: HTMLElement;
  place: HTMLElement;
}

/** Панель главного экрана: трасса или кубок, оружие и старт. */
export class HomeDeck {
  readonly root: HTMLElement;
  private readonly tabs: Record<Mode, HTMLButtonElement>;
  private readonly panes: { track: HTMLElement; cup: HTMLElement };
  private readonly duel: DuelCard;
  private readonly how: HTMLElement;
  private readonly fit: HTMLElement;
  private readonly wallet: HTMLElement;
  private readonly map: MiniMap;
  private readonly name: HTMLElement;
  private readonly length: HTMLElement;
  private readonly surface: HTMLElement;
  private readonly best: HTMLElement;
  private readonly dots: HTMLElement[];
  private readonly rounds: CupRound[];
  private readonly score: HTMLElement;
  private readonly drop: HTMLButtonElement;
  private readonly fitted: { icon: HTMLElement; name: HTMLElement }[];
  private readonly go: HTMLElement;
  private readonly shelf: TrackShelf;
  private readonly laps: number;
  /** Чья карта сейчас нарисована. */
  private drawn: TrackId = "";

  constructor(parent: HTMLElement, laps: number, shelf: TrackShelf, actions: MenuActions) {
    this.shelf = shelf;
    this.laps = laps;
    this.root = el("div", "deck", parent);
    const tabs = el("div", "tabs", this.root);
    this.tabs = {
      single: button("tab", tabs, "Гонка", () => actions.chooseMode("single")),
      cup: button("tab", tabs, "Кубок", () => actions.chooseMode("cup")),
      duel: button("tab", tabs, "Виклик", () => actions.chooseMode("duel")),
    };
    this.wallet = purse(tabs);

    const single = el("div", "pane", this.root);
    const card = el("div", "track", single);
    const step = (by: number, svg: string, label: string) => {
      const node = button("step", card, "", () => actions.stepTrack(by));
      node.setAttribute("aria-label", label);
      icon(svg, node);
    };
    step(-1, ICONS.back, "Попередня траса");
    this.map = new MiniMap(card);
    const about = el("div", "about", card);
    this.name = el("div", "title", about);
    this.length = el("div", "facts", about);
    this.surface = el("div", "facts", about);
    this.best = el("div", "facts best", about);
    const dots = el("div", "steps", about);
    this.dots = CUP_TRACKS.map(() => el("i", "", dots));
    step(1, ICONS.next, "Наступна траса");

    const cup = el("div", "pane", this.root);
    const board = el("div", "cup", cup);
    this.rounds = CUP_TRACKS.map((id, i) => {
      const root = el("div", "round", board);
      el("b", "", root, String(i + 1));
      el("span", "", root, trackInfo(id).name);
      return { root, place: el("em", "", root) };
    });
    const foot = el("div", "score", board);
    this.score = el("span", "", foot);
    this.drop = button("link", foot, "Спочатку", sure(() => this.drop, "Спочатку", "Кинути кубок?", actions.dropCup));
    this.panes = { track: single, cup };
    this.duel = new DuelCard(this.root, actions.closeDuel);
    this.how = el("div", "text how", this.root, "Проїдь три кола на час і кинь виклик. Друг поїде на такій самій машині проти твого привида.");

    const fit = button("fit", this.root, "", actions.garage);
    this.fit = fit;
    fit.setAttribute("aria-label", "Озброєння: відкрити гараж");
    this.fitted = [0, 1].map(() => {
      const item = el("span", "item", fit);
      return { icon: icon("", item), name: el("span", "", item) };
    });
    const row = el("div", "row", this.root);
    button("second", row, "Гараж", actions.garage);
    button("second small", row, "Налаштування", actions.settings);
    this.go = startButton(this.root, actions.race);
  }

  sync(profile: Profile, mode: Mode, challenge: Challenge | null): void {
    for (const id of MODES) this.tabs[id].classList.toggle("on", id === mode);
    const dared = mode === "duel" ? challenge : null;
    this.panes.track.classList.toggle("on", mode !== "cup" && !dared);
    this.panes.cup.classList.toggle("on", mode === "cup");
    this.duel.sync(dared);
    // В испытании оружия нет.
    this.fit.classList.toggle("off", mode === "duel");
    this.how.classList.toggle("off", mode !== "duel" || dared !== null);
    fillPurse(this.wallet, profile);
    const { data } = profile;
    const at = CUP_TRACKS.indexOf(data.track);
    this.dots.forEach((dot, i) => dot.classList.toggle("on", i === at));
    setText(this.name, trackInfo(data.track).name);
    const kit = this.shelf.ready(data.track);
    setText(this.length, `${this.laps} кола${kit ? ` · ${Math.round(kit.track.main.length)} м` : ""}`);
    setText(this.surface, kit ? kit.track.def.surface : "Завантажуємо…");
    const best = data.best[data.track];
    setText(this.best, best === undefined ? "Ще без кола" : `Найкраще ${formatTime(best)}`);
    if (kit && this.drawn !== data.track) {
      this.drawn = data.track;
      this.map.setTrack(kit.track);
    }

    const { cupRace } = profile;
    const mine = profile.cupRows.findIndex((r) => r.id === "player");
    const row = profile.cupRows[mine];
    this.rounds.forEach(({ root, place }, i) => {
      root.classList.toggle("next", i === cupRace);
      const done = row.places[i];
      setText(place, done ? `${done} місце · ${CUP_POINTS[done - 1]}` : i === cupRace ? "Зараз" : "");
    });
    const points = CUP_POINTS.join("-");
    setText(this.score, cupRace > 0 ? `Очки: ${row.points}, ${mine + 1} місце` : profile.data.cupsWon > 0 ? `Виграно кубків: ${profile.data.cupsWon}` : `За місце дають ${points} очок`);
    this.drop.classList.toggle("on", cupRace > 0);

    [data.front, data.rear].forEach((id, i) => {
      this.fitted[i].icon.innerHTML = ICONS[id];
      setText(this.fitted[i].name, MODULE_NAME[id]);
    });
    fillStart(this.go, profile, mode, dared);
  }
}

const startText = (profile: Profile, mode: Mode, dared: Challenge | null): string =>
  mode === "duel" ? (!dared ? "На час" : dared.table.some((l) => l.me) ? "Ще раз" : "Прийняти") : mode === "single" ? "До заїзду" : profile.cupRace === 0 ? "Почати кубок" : `Гонка ${profile.cupRace + 1}/${CUP_TRACKS.length}`;

/** Длинная надпись мельче, чтобы осталась в одну строку. */
export function fillStart(node: HTMLElement, profile: Profile, mode: Mode, dared: Challenge | null = null): void {
  const text = startText(profile, mode, dared);
  setText(node, text);
  node.classList.toggle("long", text.length > 10);
}

/** Кошелёк: гайка и число. */
export function purse(parent: HTMLElement): HTMLElement {
  const node = el("div", "wallet", parent);
  icon(ICONS.nut, node);
  return el("b", "", node);
}

export function fillPurse(node: HTMLElement, profile: Profile): void {
  setText(node, profile.free ? "вільно" : String(profile.data.credits));
  node.parentElement!.setAttribute("aria-label", profile.free ? "Вільний вибір: усе безкоштовно" : `Кредити: ${profile.data.credits}`);
}

/** Большая жёлтая кнопка внизу панели. Возвращает её надпись. */
export function startButton(parent: HTMLElement, onClick: () => void): HTMLElement {
  const go = button("go main", parent, "", onClick);
  const text = el("span", "", go);
  const marks = el("i", "bars", go);
  for (let i = 0; i < 3; i++) el("i", "", marks);
  return text;
}
