import type { TrapId } from "../../game/content/weapons";
import type { Match } from "../../game/match";
import { el } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";
import { ICONS } from "./icons";

/** Столько секунд после финиша кнопка не нажимается: палец ещё лежит на руле. */
const GUARD_SECONDS = 0.7;

const TRAPS: readonly [TrapId, string][] = [
  ["oil", "Олива"],
  ["mine", "Міна"],
];

/** Итоги гонки: место, отрыв, лучший круг, ловушка на следующий заезд и реванш. */
export class Results {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly table: HTMLElement;
  private readonly traps: Map<TrapId, HTMLElement>;
  private readonly again: HTMLButtonElement;
  private readonly rematch: () => void;
  private shownFor = 0;
  private drawn = "";

  constructor(parent: HTMLElement, rematch: () => void, chooseTrap: (trap: TrapId) => void) {
    this.rematch = rematch;
    this.root = el("div", "results", parent);
    const card = el("div", "card", this.root);
    this.title = el("div", "title", card);
    this.table = el("div", "final", card);
    const choice = el("div", "choice", card);
    el("span", "", choice).textContent = "Пастка";
    this.traps = new Map(
      TRAPS.map(([id, name]) => {
        const b = el("button", "", choice);
        el("i", "icon", b).innerHTML = ICONS[id];
        el("span", "", b).textContent = name;
        b.addEventListener("click", () => {
          chooseTrap(id);
          b.blur();
        });
        return [id, b];
      }),
    );
    this.again = el("button", "again", card) as HTMLButtonElement;
    this.again.textContent = "Реванш [Enter]";
    this.again.addEventListener("click", this.press);
  }

  /** Нажать «Реванш». Сразу после финиша ничего не делает. */
  readonly press = (): void => {
    if (this.shownFor < GUARD_SECONDS) return;
    this.again.blur();
    this.rematch();
  };

  showTrap(trap: TrapId): void {
    for (const [id, b] of this.traps) b.classList.toggle("on", id === trap);
  }

  frame(match: Match, frameSeconds: number): void {
    const { sim, player, teams } = match;
    const done = player.race.finish !== null;
    this.shownFor = done ? this.shownFor + frameSeconds : 0;
    this.root.classList.toggle("on", done);
    this.again.disabled = this.shownFor < GUARD_SECONDS;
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
    this.table.textContent = "";
    const line = (className: string, cells: readonly string[], color?: string) => {
      const row = el("div", className, this.table);
      const dot = el("i", "dot", row);
      if (color) dot.style.background = color;
      for (const text of cells) el("span", "", row).textContent = text;
    };
    line("line head", ["", "", "Час", "Найкраще коло"]);
    for (const r of rows) line(r.me ? "line me" : "line", r.cells, r.color);
  }
}
