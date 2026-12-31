import { cupDef } from "../../game/content/cups";
import type { Features } from "../../online/features";
import type { SeriesLine } from "../../online/protocol";
import { button, el, setText } from "./dom";
import type { RecordsTab } from "./records";

export interface OnlineActions {
  quickPlay(): void;
  createRoom(): void;
  joinRoom(code: string): void;
  /** Вызов другу: заезд на время против призрака. */
  challenge(): void;
  resumeSeries(id: string): void;
  records(tab: RecordsTab): void;
  /** Сервер не отвечал: спросить ещё раз. */
  connect(): void;
}

export interface OnlineView {
  features: Features;
  /** Сервер знает этого игрока. */
  known: boolean;
  /** Ответа ещё ждём. */
  asking: boolean;
  rating: number | null;
  series: readonly SeriesLine[];
}

/** Вкладка «Онлайн»: быстрая игра, своя комната, код друга, вызов и начатый кубок. */
export class OnlinePane {
  readonly root: HTMLElement;
  private readonly state: HTMLElement;
  private readonly retry: HTMLButtonElement;
  private readonly body: HTMLElement;
  private readonly field: HTMLInputElement;
  private readonly create: HTMLButtonElement;
  private readonly code: HTMLElement;
  private readonly series: HTMLButtonElement;
  private readonly seriesText: HTMLElement;
  private readonly rating: HTMLElement;
  private saved: string | null = null;

  constructor(parent: HTMLElement, actions: OnlineActions) {
    this.root = el("div", "pane online", parent);
    this.state = el("div", "text how", this.root);
    this.retry = button("second small", this.root, "Під'єднатися", actions.connect);
    this.body = el("div", "online-body", this.root);
    const first = el("div", "row", this.body);
    this.create = button("second small", first, "Створити кімнату", actions.createRoom);
    button("second small", first, "Виклик другу", actions.challenge);
    this.code = el("label", "field", this.body);
    el("span", "", this.code, "Код кімнати");
    this.field = el("input", "code", this.code);
    this.field.maxLength = 8;
    this.field.autocomplete = "off";
    this.field.setAttribute("autocapitalize", "characters");
    const join = () => {
      if (this.field.value.trim()) actions.joinRoom(this.field.value.trim().toUpperCase());
    };
    this.field.addEventListener("keydown", (e) => {
      if (e.key === "Enter") join();
    });
    button("second small", this.code, "Увійти", join);
    this.series = button("option saved-series", this.body, "", () => this.saved && actions.resumeSeries(this.saved));
    el("span", "", this.series, "Продовжити");
    this.seriesText = el("b", "", this.series);
    const foot = el("div", "row", this.body);
    button("second small", foot, "Історія", () => actions.records("races"));
    const board = button("second small", foot, "", () => actions.records("rating"));
    this.rating = el("span", "", board);
  }

  sync(on: boolean, { features, known, asking, rating, series }: OnlineView): void {
    this.root.classList.toggle("on", on);
    const about = asking ? "З'єднуємось із сервером…" : "Онлайн і виклики працюють через сервер. Зараз він не відповідає.";
    setText(this.state, !known ? about : features.quick ? "Швидка гра: до чотирьох людей, машини заводські, у всіх рівні." : "Створи кімнату і надішли друзям код або посилання.");
    this.retry.classList.toggle("off", known || asking);
    this.body.classList.toggle("off", !known);
    this.create.classList.toggle("off", !features.rooms);
    this.code.classList.toggle("off", !features.rooms);
    const [last] = series;
    this.saved = last?.id ?? null;
    this.series.classList.toggle("off", !last || !features.rooms);
    if (last) setText(this.seriesText, `${cupDef(last.cup).name} · ${last.done + 1}/${last.of}`);
    setText(this.rating, rating === null ? "Рейтинг" : `Рейтинг ${rating}`);
  }
}
