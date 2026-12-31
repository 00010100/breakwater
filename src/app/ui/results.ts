import type { Match } from "../../game/match";
import type { Feats, Shots } from "../../game/shots";
import { counted, fastest, lapLine } from "../../online/laps";
import type { CupOutcome, Outcome } from "../raceBook";
import { button, details, el, icon, setText } from "./dom";
import { FINAL_HEAD, finalRows } from "./finals";
import { cssColor, pointsText } from "./format";
import { ICONS } from "./icons";
import { bestText, featsText, lapsText, shotsMore, shotsText } from "./words";

/** Столько секунд после финиша кнопка не нажимается: палец ещё лежит на руле. */
const GUARD_SECONDS = 0.7;

export interface ResultActions {
  /** Реванш, а в кубке следующая гонка. */
  onward(): void;
  garage(): void;
}

/** «Етап 2/3 · 1 місце · +6 очок». */
const stageText = ({ stage, stages, place, gained }: CupOutcome, retired: boolean): string =>
  `Етап ${stage}/${stages} · ${place} місце${retired ? " · DNF" : ""} · +${pointsText(gained)}`;

/** Итоги гонки: место, отрыв, лучший круг, награда, кубок и что дальше. */
export class Results {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  /** Место в кубке после этапа. */
  private readonly total: HTMLElement;
  private readonly table: HTMLElement;
  private readonly cup: HTMLElement;
  /** Сколько выстрелов сделал и сколько из них попало. */
  private readonly shots: HTMLElement;
  /** Перехваты, ловушки и ящики: открываются по нажатию. */
  private readonly more: { root: HTMLDetailsElement; list: HTMLElement };
  private readonly prize: { root: HTMLElement; reward: HTMLElement; total: HTMLElement; words: HTMLElement };
  private readonly hint: HTMLElement;
  private readonly next: HTMLElement;
  private readonly buttons: HTMLButtonElement[];
  private readonly actions: ResultActions;
  private shownFor = 0;
  private drawn = "";

  constructor(parent: HTMLElement, actions: ResultActions) {
    this.actions = actions;
    this.root = el("div", "sheet results", parent);
    const card = el("div", "panel", this.root);
    this.title = el("div", "headline", card);
    this.total = el("div", "headline total", card);
    const tables = el("div", "columns", card);
    this.table = el("div", "final", tables);
    this.cup = el("div", "final standings", tables);
    this.shots = el("div", "shots", card);
    this.more = details(card, this.root, "Деталі заїзду");
    const prize = el("div", "prize", card);
    icon(ICONS.nut, prize);
    this.prize = { root: prize, reward: el("b", "", prize), total: el("span", "", prize), words: el("span", "news", prize) };
    const row = el("div", "row", card);
    const garage = button("second", row, "", () => this.press("garage"));
    el("span", "", garage, "Гараж");
    this.hint = el("small", "", garage);
    const again = button("go", row, "", () => this.press("onward"));
    this.next = el("span", "", again);
    this.buttons = [garage, again];
  }

  get open(): boolean {
    return this.shownFor > 0;
  }

  /** Нажать кнопку итогов. Сразу после финиша ничего не делает. */
  readonly press = (what: keyof ResultActions = "onward"): void => {
    if (this.shownFor < GUARD_SECONDS) return;
    this.actions[what]();
  };

  /** Игрок не в заезде. */
  hide(): void {
    this.shownFor = 0;
    this.drawn = "";
    this.more.root.open = false;
    this.root.classList.remove("on");
  }

  frame(match: Match, outcome: Outcome | null, shots: Shots, feats: Feats, frameSeconds: number, visible: boolean): void {
    const { player, teams } = match;
    const done = visible && outcome !== null && (player.race.finish !== null || outcome.retired);
    this.shownFor = done ? this.shownFor + frameSeconds : 0;
    this.root.classList.toggle("on", done);
    for (const b of this.buttons) b.disabled = this.shownFor < GUARD_SECONDS;
    if (!done) {
      this.drawn = "";
      return;
    }

    const laps = player.race.laps.map(lapLine);
    // Самый быстрый круг мог не пойти в зачёт: тогда показываем оба.
    setText(this.shots, [fastest(laps) === counted(laps) ? "" : bestText(laps), shotsText(shots)].filter(Boolean).join("\n"));
    // Таблица меняется, только когда финиширует ещё одна машина.
    const rows = finalRows(match, outcome.retired);
    const lines = [...lapsText(laps), ...shotsMore(shots), ...featsText(feats)];
    const key = JSON.stringify([rows, outcome, lines]);
    if (key === this.drawn) return;
    this.drawn = key;

    const place = match.sim.placeOf(player);
    const { cup } = outcome;
    setText(this.title, cup ? stageText(cup, outcome.retired) : outcome.retired ? "Не фінішував" : place === 1 ? "Перемога!" : `${place} місце`);
    setText(this.total, cup ? `У кубку · ${cup.total.place} місце · ${pointsText(cup.total.points)}` : "");
    this.root.classList.toggle("won", place === 1);
    this.root.classList.toggle("with-cup", cup !== null);
    this.table.textContent = "";
    const line = (table: HTMLElement, className: string, cells: readonly string[], color?: string) => {
      const row = el("div", className, table);
      const dot = el("i", "dot", row);
      if (color) dot.style.background = color;
      for (const text of cells) el("span", "", row, text);
    };
    if (!cup) line(this.table, "line head", FINAL_HEAD);
    if (!cup) for (const r of rows) line(this.table, r.me ? "line me" : "line", r.cells, r.color);

    this.cup.textContent = "";
    if (cup) {
      line(this.cup, "line head", ["", "Залік кубка", "Час етапу", "Етап", "Очки"]);
      cup.rows.forEach(({ id, points, gained, was }, i) => {
        const at = teams.findIndex((t) => t.id === id);
        const time = rows.find((r) => r.id === id)?.cells[2] ?? "";
        line(this.cup, at === 0 ? "line me" : "line", [`${i + 1}`, teams[at].name, time === "ще їде" ? "DNF" : time, `+${gained}`, String(points)], cssColor(teams[at].color));
        // На сколько мест команда поднялась или опустилась в кубке.
        const up = was === 0 ? 0 : was - (i + 1);
        const move = el("em", up > 0 ? "move up" : up < 0 ? "move down" : "move", this.cup.lastElementChild as HTMLElement);
        if (up !== 0) el("i", "", move);
        if (up !== 0) el("b", "", move, String(Math.abs(up)));
      });
    }

    this.more.list.textContent = "";
    for (const text of lines) el("div", "", this.more.list, text);

    const { prize } = this;
    setText(prize.reward, outcome.reward === null ? outcome.why : `+${outcome.reward}`);
    setText(prize.total, outcome.reward === null ? "без нагород" : `усього ${outcome.credits}`);
    setText(prize.words, outcome.news);
    setText(this.hint, outcome.offer || "змінити зброю або колір");
    this.hint.classList.toggle("offer", outcome.offer !== "");
    setText(this.next, outcome.onward);
  }
}
