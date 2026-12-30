import { type LevelId, LEVELS, PLAYER } from "../../game/content/rivals";
import { type TrackId, trackInfo } from "../../game/content/tracks";
import { CUP_POINTS, CUP_TRACKS, placeIn, pointsIn } from "../../game/cup";
import type { Challenge } from "../../online/protocol";
import type { Profile } from "../profile";
import type { TrackShelf } from "../tracks";
import { button, Choice, el, icon, setText, sure } from "./dom";
import { DuelCard } from "./duel";
import { formatTime, pointsText } from "./format";
import { ICONS } from "./icons";
import type { MenuActions } from "./menu";
import { MiniMap } from "./minimap";
import { MODULE_NAME } from "./words";

/** Во что играем: гонка на выбранной трассе, кубок, заезд на время с вызовом другу или гонка вдвоём по сети. */
export type Mode = "single" | "cup" | "duel" | "duo";
/** Игра с другом. */
type Friendly = "duel" | "duo";
const FRIENDLY: readonly [Friendly, string][] = [
  ["duel", "Виклик"],
  ["duo", "Гонка вдвох"],
];
const isFriendly = (mode: Mode): mode is Friendly => mode === "duel" || mode === "duo";
const HOW: Record<Friendly, string> = {
  duel: "Проїдь три кола на час. Друг поїде на такій самій машині проти твого привида.",
  duo: "Наживо: ви двоє і два боти. Машина твоя, але без покращень.",
};

interface CupRound {
  root: HTMLElement;
  place: HTMLElement;
}

/** Панель главного экрана: трасса или кубок, оружие и старт. */
export class HomeDeck {
  readonly root: HTMLElement;
  private readonly tabs: Record<"single" | "cup" | "friends", HTMLButtonElement>;
  private readonly panes: { track: HTMLElement; cup: HTMLElement };
  private readonly duel: DuelCard;
  private readonly how: HTMLElement;
  /** Вызов или гонка вдвоём. */
  private readonly friendly: HTMLElement;
  private readonly choices: Record<Friendly, HTMLButtonElement>;
  private lastFriendly: Friendly = "duel";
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
  /** Прошлый кубок и вход в историю. */
  private readonly last: { root: HTMLElement; title: HTMLElement; text: HTMLElement; table: HTMLButtonElement };
  /** Сложность: под трассой и под кубком. */
  private readonly levels: Record<"track" | "cup", Choice<LevelId>>;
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
      friends: button("tab", tabs, "Друзі", () => actions.chooseMode(this.lastFriendly)),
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

    const levels = (pane: HTMLElement) => new Choice(pane, "Складність суперників", LEVELS, actions.chooseLevel);
    const trackLevels = levels(single);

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
    const past = el("div", "past", cup);
    const words = el("div", "words", past);
    this.last = {
      root: words,
      title: el("span", "", words),
      text: el("b", "", words),
      table: button("second small", past, "Таблиця", actions.cupTable),
    };
    button("second small", past, "Історія", actions.cupHistory);
    this.levels = { track: trackLevels, cup: levels(cup) };
    this.panes = { track: single, cup };
    this.duel = new DuelCard(this.root, actions.closeDuel);
    this.how = el("div", "text how", this.root);
    this.friendly = el("div", "row friendly", this.root);
    this.choices = Object.fromEntries(
      FRIENDLY.map(([id, name]) => [id, button("second small", this.friendly, name, () => actions.chooseMode(id))]),
    ) as Record<Friendly, HTMLButtonElement>;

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
    const friendly = isFriendly(mode);
    if (friendly) this.lastFriendly = mode;
    this.tabs.single.classList.toggle("on", mode === "single");
    this.tabs.cup.classList.toggle("on", mode === "cup");
    this.tabs.friends.classList.toggle("on", friendly);
    for (const [id] of FRIENDLY) this.choices[id].classList.toggle("on", id === mode);
    const dared = mode === "duel" ? challenge : null;
    this.panes.track.classList.toggle("on", mode !== "cup" && !dared);
    this.panes.cup.classList.toggle("on", mode === "cup");
    this.duel.sync(dared);
    // С другом вместо оружия выбирают, как играть.
    this.fit.classList.toggle("off", friendly);
    this.friendly.classList.toggle("off", !friendly || dared !== null);
    this.how.classList.toggle("off", !friendly || dared !== null);
    if (friendly) setText(this.how, HOW[mode]);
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

    const { cupRace, cupRows } = profile;
    const mine = cupRows.findIndex((r) => r.id === PLAYER.id);
    const row = cupRows[mine];
    this.rounds.forEach(({ root, place }, i) => {
      root.classList.toggle("next", i === cupRace);
      const done = row.places[i];
      setText(place, done ? `${done} місце · ${pointsText(CUP_POINTS[done - 1])}` : i === cupRace ? "Зараз" : "");
    });
    setText(this.score, cupRace > 0 ? `У кубку: ${mine + 1} місце, ${pointsText(row.points)}` : `${CUP_POINTS.join("–")} · нічию вирішує останній етап`);
    this.drop.classList.toggle("on", cupRace > 0);
    // Начатая серия важнее прошлой.
    this.last.table.classList.toggle("off", cupRace === 0);
    const [last] = data.cups;
    this.last.root.classList.toggle("off", cupRace > 0);
    setText(this.last.title, last ? "Останній кубок" : "Результат кубка");
    setText(this.last.text, last ? `${placeIn(last, PLAYER.id)} місце · ${pointsText(pointsIn(last, PLAYER.id))}` : "залишиться в історії");
    this.root.classList.toggle("with-cup", mode === "cup");
    // Заезд на время идёт без соперников, а начатый кубок сложность не меняет.
    this.levels.track.root.classList.toggle("off", mode === "duel");
    this.levels.track.sync(data.level);
    this.levels.cup.sync(profile.levelFor(true), cupRace > 0);

    [data.front, data.rear].forEach((id, i) => {
      this.fitted[i].icon.innerHTML = ICONS[id];
      setText(this.fitted[i].name, MODULE_NAME[id]);
    });
    fillStart(this.go, profile, mode, dared);
  }
}

function startText(profile: Profile, mode: Mode, dared: Challenge | null): string {
  if (mode === "single") return "До заїзду";
  if (mode === "duo") return "Створити";
  if (mode === "cup") return profile.cupRace === 0 ? "Почати кубок" : `Продовжити · етап ${profile.cupRace + 1}/${CUP_TRACKS.length}`;
  if (!dared) return "На час";
  return dared.table.some((l) => l.me) ? "Ще раз" : "Прийняти";
}

/** Длинная надпись мельче, чтобы осталась в одну строку. */
export function fillStart(node: HTMLElement, profile: Profile, mode: Mode, dared: Challenge | null = null): void {
  const text = startText(profile, mode, dared);
  setText(node, text);
  node.classList.toggle("long", text.length > 10);
  node.parentElement!.classList.toggle("tight", text.length > 14);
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
