import { type LevelId, LEVELS, PLAYER } from "../../game/content/rivals";
import { CUPS, cupDef } from "../../game/content/cups";
import { type TrackId, trackInfo, TRACKS } from "../../game/content/tracks";
import { bestCup, CUP_POINTS, placeIn, pointsIn } from "../../game/cup";
import type { Track } from "../../game/sim/track";
import { openCups, openTracks } from "../../online/features";
import type { Challenge } from "../../online/protocol";
import type { Profile } from "../profile";
import type { TrackShelf } from "../tracks";
import { button, Choice, el, icon, setText, sure } from "./dom";
import { DuelCard } from "./duel";
import { formatTime, pointsText } from "./format";
import { ICONS } from "./icons";
import type { MenuActions } from "./menu";
import { MiniMap } from "./minimap";
import { OnlinePane, type OnlineView } from "./onlinePane";
import { MODULE_NAME, sights } from "./words";

const HOW_DUEL = "Проїдь три кола на час. Друг поїде на такій самій машині проти твого привида.";

/** Во что играем: гонка на выбранной трассе, кубок, сеть или заезд на время с вызовом другу. */
export type Mode = "single" | "cup" | "online" | "duel";

/** Этап кубка на карточке: карта, название и что там получилось. */
interface CupRound {
  root: HTMLElement;
  map: MiniMap;
  name: HTMLElement;
  about: HTMLElement;
  surface: HTMLElement;
  sights: HTMLElement;
  place: HTMLElement;
  drawn: TrackId;
}

/** Панель главного экрана: трасса или кубок, оружие и старт. */
export class HomeDeck {
  readonly root: HTMLElement;
  private readonly tabs: Record<"single" | "cup" | "online", HTMLButtonElement>;
  private readonly panes: { track: HTMLElement; cup: HTMLElement };
  private readonly duel: DuelCard;
  private readonly how: HTMLElement;
  private readonly online: OnlinePane;
  private readonly fit: HTMLElement;
  private readonly wallet: HTMLElement;
  private readonly map: MiniMap;
  private readonly name: HTMLElement;
  private readonly length: HTMLElement;
  private readonly surface: HTMLElement;
  private readonly sights: HTMLElement;
  private readonly best: HTMLElement;
  private readonly dots: HTMLElement[];
  private readonly rounds: CupRound[];
  private readonly pack: { root: HTMLElement; title: HTMLElement; text: HTMLElement };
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
      cup: button("tab", tabs, "Кубки", () => actions.chooseMode("cup")),
      online: button("tab", tabs, "Онлайн", () => actions.chooseMode("online")),
    };
    this.wallet = purse(tabs);

    const single = el("div", "pane", this.root);
    const card = el("div", "track", single);
    const step = (parent: HTMLElement, svg: string, label: string, press: () => void) => {
      const node = button("step", parent, "", press);
      node.setAttribute("aria-label", label);
      icon(svg, node);
    };
    step(card, ICONS.back, "Попередня траса", () => actions.stepTrack(-1));
    this.map = new MiniMap(card);
    const about = el("div", "about", card);
    this.name = el("div", "title", about);
    this.length = el("div", "facts", about);
    this.surface = el("div", "facts", about);
    this.sights = el("div", "sights", about);
    this.best = el("div", "facts best", about);
    const dots = el("div", "steps", about);
    this.dots = TRACKS.map(() => el("i", "", dots));
    step(card, ICONS.next, "Наступна траса", () => actions.stepTrack(1));

    const levels = (pane: HTMLElement) => new Choice(pane, "Складність суперників", LEVELS, actions.chooseLevel);
    const trackLevels = levels(single);

    const cup = el("div", "pane", this.root);
    const board = el("div", "cup", cup);
    const pack = el("div", "pack", board);
    if (CUPS.length > 1) step(pack, ICONS.back, "Попередній кубок", () => actions.stepPack(-1));
    const title = el("div", "title", pack);
    if (CUPS.length > 1) step(pack, ICONS.next, "Наступний кубок", () => actions.stepPack(1));
    this.pack = { root: pack, title, text: el("div", "facts", board) };
    const rounds = el("div", "rounds", board);
    this.rounds = cupDef(null).tracks.map(() => {
      const root = el("div", "round", rounds);
      return { root, map: new MiniMap(root), name: el("span", "", root), about: el("small", "", root), surface: el("small", "surface", root), sights: el("div", "sights", root), place: el("em", "", root), drawn: "" };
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
    this.online = new OnlinePane(this.root, actions);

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

  sync(profile: Profile, mode: Mode, challenge: Challenge | null, net: OnlineView): void {
    this.tabs.single.classList.toggle("on", mode === "single");
    this.tabs.cup.classList.toggle("on", mode === "cup");
    this.tabs.online.classList.toggle("on", mode === "online" || mode === "duel");
    this.online.sync(mode === "online", net);
    const dared = mode === "duel" ? challenge : null;
    this.panes.track.classList.toggle("on", mode === "single" || (mode === "duel" && !dared));
    this.panes.cup.classList.toggle("on", mode === "cup");
    this.duel.sync(dared);
    // Выбранному кубку и сети нужно место: оружие меняют в гараже.
    this.fit.classList.toggle("off", mode !== "single");
    this.how.classList.toggle("off", mode !== "duel" || dared !== null);
    if (mode === "duel") setText(this.how, HOW_DUEL);
    fillPurse(this.wallet, profile);
    const { data } = profile;
    const at = TRACKS.findIndex((t) => t.id === data.track);
    const tracks = openTracks(net.features);
    this.dots.forEach((dot, i) => {
      dot.classList.toggle("on", i === at);
      dot.classList.toggle("off", !tracks.includes(TRACKS[i]));
    });
    this.pack.root.classList.toggle("single", openCups(net.features).length < 2);
    setText(this.name, trackInfo(data.track).name);
    const kit = this.shelf.ready(data.track);
    setText(this.length, `${this.laps} кола${kit ? ` · ${Math.round(kit.track.main.length)} м` : ""}`);
    setText(this.surface, kit ? kit.track.def.surface : "Завантажуємо…");
    const lap = data.best[data.track];
    setText(this.best, lap === undefined ? "Ще без кола" : `Найкраще ${formatTime(lap)}`);
    if (kit && this.drawn !== data.track) {
      this.drawn = data.track;
      this.map.setTrack(kit.track);
      drawSights(this.sights, kit.track, true);
    }

    const { cupRace, cupRows, cupTracks } = profile;
    const pack = cupDef(data.pack);
    setText(this.pack.title, `${pack.number} · ${pack.name}`);
    setText(this.pack.text, pack.text);
    const mine = cupRows.findIndex((r) => r.id === PLAYER.id);
    const row = cupRows[mine];
    this.rounds.forEach((round, i) => {
      const { root, place, name, about, map } = round;
      const id = cupTracks[i];
      const { track } = this.shelf.ready(id) ?? {};
      setText(name, trackInfo(id).name);
      if (track && round.drawn !== id) {
        round.drawn = id;
        map.setTrack(track);
        drawSights(round.sights, track);
      }
      root.classList.toggle("next", i === cupRace);
      const done = row.places[i];
      setText(place, done ? `${done} місце · ${pointsText(CUP_POINTS[done - 1])}` : "");
      setText(about, track ? `${Math.round(track.main.length)} м` : "");
      setText(round.surface, track?.def.surface ?? "");
    });
    setText(this.score, cupRace > 0 ? `У кубку: ${mine + 1} місце, ${pointsText(row.points)}` : `${CUP_POINTS.join("–")} · нічию вирішує останній етап`);
    this.drop.classList.toggle("on", cupRace > 0);
    // Начатая серия важнее прошлой.
    this.last.table.classList.toggle("off", cupRace === 0);
    const last = data.cups.find((c) => c.cup === data.pack);
    this.last.root.classList.toggle("off", cupRace > 0);
    const best = last && bestCup(data.cups, PLAYER.id, last.level, data.pack);
    setText(this.last.title, !last ? "Результат кубка" : best && best !== last ? `Останній · найкращий ${placeIn(best, PLAYER.id)} місце` : "Останній кубок");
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

/** Значки примет трассы. words — ещё и словами: там, где есть место. */
function drawSights(parent: HTMLElement, track: Track, words = false): void {
  parent.textContent = "";
  for (const { icon: name, text } of sights(track)) {
    const item = el("span", "", parent);
    item.title = text;
    icon(ICONS[name], item);
    if (words) el("small", "", item, text);
    else item.setAttribute("aria-label", text);
  }
}

function startText(profile: Profile, mode: Mode, dared: Challenge | null): string {
  if (mode === "single") return "До заїзду";
  if (mode === "online") return "Швидка гра";
  if (mode === "cup") return profile.cupRace === 0 ? "Почати кубок" : `Продовжити · етап ${profile.cupRace + 1}/${profile.cupTracks.length}`;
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
