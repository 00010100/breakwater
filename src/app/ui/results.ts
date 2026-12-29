import type { Match } from "../../game/match";
import { button, el } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";

/** Столько секунд после финиша кнопка не нажимается: палец ещё лежит на руле. */
const GUARD_SECONDS = 0.7;

export interface ResultActions {
  rematch(): void;
  garage(): void;
}

/** Итоги гонки: место, отрыв, лучший круг, реванш и гараж. */
export class Results {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly table: HTMLElement;
  private readonly buttons: HTMLButtonElement[];
  private readonly actions: ResultActions;
  private shownFor = 0;
  private drawn = "";

  constructor(parent: HTMLElement, actions: ResultActions) {
    this.actions = actions;
    this.root = el("div", "sheet results", parent);
    const card = el("div", "panel", this.root);
    this.title = el("div", "headline", card);
    this.table = el("div", "final", card);
    const row = el("div", "row", card);
    const garage = button("second", row, "", () => this.press("garage"));
    el("span", "", garage, "Гараж");
    el("small", "", garage, "змінити пастку або колір");
    const again = button("go", row, "", () => this.press("rematch"));
    el("span", "", again, "Реванш");
    this.buttons = [garage, again];
  }

  get open(): boolean {
    return this.shownFor > 0;
  }

  /** Нажать кнопку итогов. Сразу после финиша ничего не делает. */
  readonly press = (what: keyof ResultActions = "rematch"): void => {
    if (this.shownFor < GUARD_SECONDS) return;
    this.actions[what]();
  };

  frame(match: Match, frameSeconds: number, visible: boolean): void {
    const { sim, player, teams } = match;
    const done = visible && player.race.finish !== null;
    this.shownFor = done ? this.shownFor + frameSeconds : 0;
    this.root.classList.toggle("on", done);
    for (const b of this.buttons) b.disabled = this.shownFor < GUARD_SECONDS;
    if (!done) {
      this.drawn = "";
      return;
    }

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
    const key = JSON.stringify(rows);
    if (key === this.drawn) return;
    this.drawn = key;

    const place = sim.placeOf(player);
    this.title.textContent = place === 1 ? "Перемога!" : `${place} місце`;
    this.root.classList.toggle("won", place === 1);
    this.table.textContent = "";
    const line = (className: string, cells: readonly string[], color?: string) => {
      const row = el("div", className, this.table);
      const dot = el("i", "dot", row);
      if (color) dot.style.background = color;
      for (const text of cells) el("span", "", row, text);
    };
    line("line head", ["", "", "Час", "Найкраще коло"]);
    for (const r of rows) line(r.me ? "line me" : "line", r.cells, r.color);
  }
}
