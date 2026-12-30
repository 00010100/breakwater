import type { Match } from "../../game/match";
import type { Shots } from "../../game/shots";
import { CUP_WON, type Outcome } from "../raceBook";
import { button, el, icon, setText } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";
import { ICONS } from "./icons";
import { shotsText } from "./words";

/** Столько секунд после финиша кнопка не нажимается: палец ещё лежит на руле. */
const GUARD_SECONDS = 0.7;

export interface ResultActions {
  /** Реванш, а в кубке следующая гонка. */
  onward(): void;
  garage(): void;
}

/** Итоги гонки: место, отрыв, лучший круг, награда, кубок и что дальше. */
export class Results {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly table: HTMLElement;
  private readonly cup: HTMLElement;
  /** Сколько выстрелов сделал и сколько из них попало. */
  private readonly shots: HTMLElement;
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
    const tables = el("div", "columns", card);
    this.table = el("div", "final", tables);
    this.cup = el("div", "final standings", tables);
    this.shots = el("div", "shots", card);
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
    this.root.classList.remove("on");
  }

  frame(match: Match, outcome: Outcome | null, shots: Shots, frameSeconds: number, visible: boolean): void {
    const { sim, player, teams } = match;
    const done = visible && player.race.finish !== null && outcome !== null;
    this.shownFor = done ? this.shownFor + frameSeconds : 0;
    this.root.classList.toggle("on", done);
    for (const b of this.buttons) b.disabled = this.shownFor < GUARD_SECONDS;
    if (!done) {
      this.drawn = "";
      return;
    }

    setText(this.shots, shotsText(player.fighter.loadout.front.kind, shots));
    // Таблица меняется, только когда финиширует ещё одна машина.
    const leader = sim.order[0].race.finish!;
    const rows = sim.order.map((racer, i) => {
      const { finish, best } = racer.race;
      const team = teams[sim.racers.indexOf(racer)];
      return {
        me: racer === player,
        color: cssColor(team.color),
        // Кто ещё едет, места пока не получил.
        cells: [
          finish === null ? "–" : `${i + 1}`,
          team.name,
          finish === null ? "ще їде" : i === 0 ? formatTime(finish) : formatGap(finish - leader),
          best === null ? "–" : formatTime(best),
        ],
      };
    });
    const key = JSON.stringify([rows, outcome]);
    if (key === this.drawn) return;
    this.drawn = key;

    const place = sim.placeOf(player);
    const { cup } = outcome;
    setText(this.title, cup?.verdict || (place === 1 ? "Перемога!" : `${place} місце`));
    this.root.classList.toggle("won", place === 1 || cup?.verdict === CUP_WON);
    this.root.classList.toggle("with-cup", cup !== null);
    this.table.textContent = "";
    const line = (table: HTMLElement, className: string, cells: readonly string[], color?: string) => {
      const row = el("div", className, table);
      const dot = el("i", "dot", row);
      if (color) dot.style.background = color;
      for (const text of cells) el("span", "", row, text);
    };
    line(this.table, "line head", ["", "", "Час", "Краще коло"]);
    for (const r of rows) line(this.table, r.me ? "line me" : "line", r.cells, r.color);

    this.cup.textContent = "";
    if (cup) {
      line(this.cup, "line head", ["", `Кубок, гонка ${cup.race}/${cup.races}`, "Очки"]);
      cup.rows.forEach((r, i) => {
        const at = teams.findIndex((t) => t.id === r.id);
        line(this.cup, at === 0 ? "line me" : "line", [`${i + 1}`, teams[at].name, String(r.points)], cssColor(teams[at].color));
      });
    }

    const { prize } = this;
    setText(prize.reward, outcome.reward === null ? outcome.why : `+${outcome.reward}`);
    setText(prize.total, outcome.reward === null ? "без нагород" : `усього ${outcome.credits}`);
    setText(prize.words, outcome.news);
    setText(this.hint, outcome.offer || "змінити зброю або колір");
    this.hint.classList.toggle("offer", outcome.offer !== "");
    setText(this.next, outcome.onward);
  }
}
