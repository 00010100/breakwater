import { type Keep, type LinkChoice, NAME_LIMIT } from "../../online/protocol";
import { button, el, setText } from "./dom";

export interface AccountActions {
  /** Где хранить прогресс: в браузере или на сервере. */
  toggleServer(): void;
  rename(name: string): void;
  /** Показать код, который вводят в Telegram. */
  askCode(): void;
  /** В Telegram ввели код из браузера. */
  lookCode(code: string): void;
  confirmLink(keep: Keep): void;
  closeAccount(): void;
}

export interface AccountView {
  /** null — сервер ещё не знает этого игрока. */
  name: string | null;
  /** Прогресс ведёт сервер. */
  server: boolean;
  /** Игра открыта внутри Telegram. */
  inTelegram: boolean;
  /** Сервер умеет проверять вход из Telegram. */
  telegramReady: boolean;
  linked: boolean;
  code: string | null;
  choice: LinkChoice | null;
}

const gist = ({ credits, races, cars }: LinkChoice[Keep]): string => `${credits} кредитів, гонок: ${races}, машин: ${cars}`;

/** Панель «Профіль»: имя, где живёт прогресс, привязка Telegram. */
export class AccountSheet {
  private readonly root: HTMLElement;
  private readonly name: HTMLInputElement;
  private readonly where: HTMLElement;
  private readonly about: HTMLElement;
  private readonly link: HTMLElement;
  private readonly ask: HTMLButtonElement;
  private readonly code: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly entry: HTMLElement;
  private readonly field: HTMLInputElement;
  private readonly choice: HTMLElement;
  private readonly keep: Record<Keep, { root: HTMLButtonElement; what: HTMLElement }>;

  constructor(parent: HTMLElement, actions: AccountActions) {
    this.root = el("div", "sheet account", parent);
    const card = el("div", "panel", this.root);
    el("div", "headline", card, "Профіль");

    const who = el("label", "field", card);
    el("span", "", who, "Ім'я для друзів");
    this.name = el("input", "", who);
    this.name.maxLength = NAME_LIMIT;
    this.name.autocomplete = "off";
    this.name.addEventListener("change", () => actions.rename(this.name.value));
    this.name.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.name.blur();
    });

    const progress = button("option", card, "", actions.toggleServer);
    el("span", "", progress, "Прогрес зберігається");
    this.where = el("b", "", progress);
    this.about = el("div", "text", card);

    this.link = el("div", "link-box", card);
    this.ask = button("second small", this.link, "Прив'язати Telegram", actions.askCode);
    this.code = el("div", "title link-code", this.link);
    this.hint = el("div", "text", this.link);
    this.entry = el("label", "field", this.link);
    el("span", "", this.entry, "Код із браузера");
    this.field = el("input", "code", this.entry);
    this.field.maxLength = 12;
    this.field.autocomplete = "off";
    this.field.addEventListener("keydown", (e) => {
      if (e.key === "Enter") actions.lookCode(this.field.value);
    });
    button("second small", this.entry, "Далі", () => actions.lookCode(this.field.value));

    this.choice = el("div", "choice", this.link);
    el("div", "text", this.choice, "Який прогрес залишити? Другий більше не відкриється.");
    const row = el("div", "row", this.choice);
    const pick = (keep: Keep, title: string) => {
      const root = button("second small", row, "", () => actions.confirmLink(keep));
      el("span", "", root, title);
      return { root, what: el("small", "", root) };
    };
    this.keep = { browser: pick("browser", "З браузера"), telegram: pick("telegram", "З Telegram") };

    button("go on", card, "Готово", actions.closeAccount);
  }

  show(on: boolean): void {
    this.root.classList.toggle("on", on);
    if (!on) this.field.value = "";
  }

  sync(v: AccountView): void {
    if (document.activeElement !== this.name) this.name.value = v.name ?? "";
    this.name.placeholder = v.name === null ? "Сервер не відповідає" : "";
    this.name.disabled = v.name === null;
    setText(this.where, v.server ? "на сервері" : "у цьому браузері");
    setText(
      this.about,
      v.server
        ? "Нагороди нараховує сервер, коли перевірить заїзд. Прогрес цього браузера лежить окремо."
        : "На сервері прогрес свій і починається з нуля: гроші з браузера сервер не приймає.",
    );
    this.link.classList.toggle("off", !v.telegramReady || v.name === null);
    this.ask.classList.toggle("off", v.inTelegram || v.linked || v.code !== null);
    setText(this.code, v.code?.replace(/(.{4})(?=.)/g, "$1 ") ?? "");
    this.code.classList.toggle("off", v.code === null);
    setText(
      this.hint,
      v.linked && !v.inTelegram
        ? "Telegram прив'язано: там і тут один профіль."
        : v.code
          ? "Відкрий гру в Telegram, «Налаштування», «Профіль», і введи цей код. Діє 10 хвилин."
          : "",
    );
    this.hint.classList.toggle("off", !this.hint.textContent);
    this.entry.classList.toggle("off", !v.inTelegram || v.choice !== null);
    this.choice.classList.toggle("off", v.choice === null);
    if (v.choice) for (const side of ["browser", "telegram"] as const) setText(this.keep[side].what, gist(v.choice[side]));
  }
}
