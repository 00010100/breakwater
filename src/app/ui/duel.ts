import { carOf } from "../../game/content/cars";
import { trackInfo } from "../../game/content/tracks";
import type { Challenge, ChallengeLine } from "../../online/protocol";
import type { TrialRecord } from "../online/duels";
import { button, el, setText } from "./dom";
import { formatGap, formatTime } from "./format";
import { LinkRow } from "./share";

/** Столько секунд после финиша кнопка не нажимается: палец ещё лежит на руле. */
const GUARD_SECONDS = 0.7;

const line = (parent: HTMLElement, cells: readonly string[], me: boolean): void => {
  const row = el("div", me ? "line me" : "line", parent);
  for (const text of cells) el("span", "", row, text);
};

/** Первые строки таблицы и своя, если она ниже. */
function rowsOf(table: readonly ChallengeLine[], limit: number): { place: number; line: ChallengeLine }[] {
  const all = table.map((l, i) => ({ place: i + 1, line: l }));
  const mine = all.find((r) => r.line.me);
  const top = all.slice(0, limit);
  if (mine && !top.includes(mine)) top[top.length - 1] = mine;
  return top;
}

/** Карточка вызова на главном экране. */
export class DuelCard {
  readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly facts: HTMLElement;
  private readonly table: HTMLElement;
  private readonly note: HTMLElement;
  private drawn = "";

  constructor(parent: HTMLElement, onClose: () => void) {
    this.root = el("div", "duel", parent);
    const head = el("div", "duel-head", this.root);
    this.title = el("div", "title", head);
    button("link on", head, "Закрити", onClose);
    this.facts = el("div", "facts", this.root);
    this.table = el("div", "lines", this.root);
    this.note = el("div", "facts best", this.root);
  }

  sync(challenge: Challenge | null): void {
    this.root.classList.toggle("on", challenge !== null);
    if (!challenge) return;
    const key = JSON.stringify([challenge.id, challenge.table, challenge.open]);
    if (key === this.drawn) return;
    this.drawn = key;
    const { by, track, car, table, ghost, open } = challenge;
    setText(this.title, by);
    setText(this.facts, `${trackInfo(track).name} · «${carOf(car).name}» · 3 кола`);
    this.table.textContent = "";
    for (const { place, line: l } of rowsOf(table, 3)) line(this.table, [`${place}`, l.name, formatTime(l.time)], l.me);
    const target = !ghost ? "" : ghost.me ? "Попереду їде твій привид" : `Попереду їде привид: ${ghost.name}`;
    setText(this.note, open ? target : "Траса або машина змінилися, проїхати вже не можна");
  }
}

export interface DuelActions {
  /** Проехать ещё раз. */
  again(): void;
  /** Бросить вызов этим заездом. */
  dare(): void;
  home(): void;
  copied(done: boolean): void;
}

/** Что показать после финиша испытания. */
export interface DuelOutcome {
  run: Pick<TrialRecord, "time" | "best">;
  /** Соперник, за которым ехали. null — ехали одни. */
  against: { name: string; time: number; me: boolean } | null;
  state: "local" | "checking" | "done" | "failed";
  /** Почему сервер не принял заезд. */
  why: string;
  challenge: Challenge | null;
  link: string | null;
}

/** Итоги испытания: время, отрыв от призрака, таблица и ссылка для друга. */
export class DuelResults {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly facts: HTMLElement;
  private readonly table: HTMLElement;
  private readonly state: HTMLElement;
  private readonly link: LinkRow;
  private readonly dare: HTMLButtonElement;
  private readonly buttons: HTMLButtonElement[];
  private readonly actions: DuelActions;
  private shownFor = 0;
  private drawn: DuelOutcome | null = null;

  constructor(parent: HTMLElement, actions: DuelActions) {
    this.actions = actions;
    this.root = el("div", "sheet results duel-results", parent);
    const card = el("div", "panel", this.root);
    this.title = el("div", "headline", card);
    this.facts = el("div", "text", card);
    this.table = el("div", "final lines", card);
    this.state = el("div", "text", card);
    this.link = new LinkRow(card, actions.copied);
    const row = el("div", "row", card);
    const press = (what: "home" | "again" | "dare") => () => this.press(what);
    const home = button("second small", row, "До меню", press("home"));
    const again = button("second small", row, "Ще раз", press("again"));
    this.dare = button("go", row, "Кинути виклик", press("dare"));
    this.buttons = [home, again, this.dare];
  }

  get open(): boolean {
    return this.shownFor > 0;
  }

  readonly press = (what: "home" | "again" | "dare" = "again"): void => {
    if (this.shownFor < GUARD_SECONDS) return;
    this.actions[what]();
  };

  hide(): void {
    this.shownFor = 0;
    this.drawn = null;
    this.root.classList.remove("on");
  }

  frame(outcome: DuelOutcome | null, frameSeconds: number, visible: boolean): void {
    const on = visible && outcome !== null;
    this.shownFor = on ? this.shownFor + frameSeconds : 0;
    this.root.classList.toggle("on", on);
    for (const b of this.buttons) b.disabled = this.shownFor < GUARD_SECONDS || (b === this.dare && outcome?.state === "checking");
    if (!outcome || outcome === this.drawn) return;
    this.drawn = outcome;
    const { run, against, state, why, challenge, link } = outcome;
    const gap = against ? run.time - against.time : 0;
    this.root.classList.toggle("won", against !== null && gap < 0);
    setText(this.title, !against ? formatTime(run.time) : `${formatGap(gap)} ${gap < 0 ? "Швидше!" : "Повільніше"}`);
    const rival = against ? `, ${against.me ? "твій привид" : against.name}: ${formatTime(against.time)}` : "";
    setText(this.facts, `Три кола: ${formatTime(run.time)}${rival}. Краще коло ${formatTime(run.best)}`);

    this.table.textContent = "";
    if (challenge) for (const { place, line: l } of rowsOf(challenge.table, 4)) line(this.table, [`${place}`, l.name, formatTime(l.time)], l.me);
    const words: Record<DuelOutcome["state"], string> = {
      local: "Кинь виклик: друг поїде на такій самій машині проти твого привида.",
      checking: "Сервер перевіряє заїзд…",
      done: link ? "Надішли другу посилання. Воно відкриє цей самий виклик." : "",
      failed: why,
    };
    setText(this.state, words[state]);
    this.state.classList.toggle("off", !words[state]);
    this.link.set(link);
    this.dare.classList.toggle("off", challenge !== null);
  }
}
