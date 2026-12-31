import { type Keep, type LinkChoice, NAME_LIMIT, type ProfileGist } from "../../online/protocol";
import { button, el, setText, sure } from "./dom";
import { dateText } from "./format";
import type { RecordsTab } from "./records";

export interface AccountActions {
  /** Чей прогресс сейчас открыт: этого браузера или с сервера. */
  useProgress(where: "device" | "server"): void;
  rename(name: string): void;
  /** Показать код для второго устройства. */
  askDevice(): void;
  /** Показать код, который вводят в Telegram. */
  askCode(): void;
  /** Ввели код: в браузере — с другого устройства, в Telegram — из браузера. */
  enterCode(code: string): void;
  /** Уйти на страницу Telegram. */
  loginTelegram(): void;
  confirmLink(keep: Keep): void;
  /** Сохранить прогресс браузера на сервере на память. */
  archive(): void;
  signOut(): void;
  records(tab: RecordsTab): void;
  closeAccount(): void;
}

/** device — прогресс только здесь, saved — всё подтвердил сервер, waiting — что-то ещё не дошло. */
export type Kept = "device" | "saved" | "waiting";

export interface AccountView {
  /** null — сервер ещё не знает этого игрока. */
  name: string | null;
  kept: Kept;
  /** Когда сервер отвечал в последний раз, мс. */
  savedAt: number | null;
  device: ProfileGist & { at: number };
  /** null — сервер ещё не отвечал. */
  server: ProfileGist | null;
  /** Игра открыта внутри Telegram. */
  inTelegram: boolean;
  /** Сервер умеет проверять вход из Telegram. */
  telegramReady: boolean;
  /** В браузере работает «Увійти через Telegram». */
  loginReady: boolean;
  linked: boolean;
  /** Здесь раньше играл гость, и к нему можно вернуться. */
  hasGuest: boolean;
  code: { text: string; use: "device" | "telegram" } | null;
  choice: LinkChoice | null;
}

const KEPT: Record<Kept, string> = { device: "На цьому пристрої", saved: "Збережено на сервері", waiting: "Очікує синхронізації" };
const gist = ({ credits, races, cars }: ProfileGist): string => `${credits} кредитів · гонок ${races} · машин ${cars}`;
const CODE_HELP = {
  device: "Введи цей код у грі на іншому пристрої: «Налаштування», «Профіль». Діє 5 хвилин і один раз.",
  telegram: "Відкрий гру в Telegram, «Налаштування», «Профіль», і введи цей код. Діє 10 хвилин.",
} as const;

/** Панель «Профіль»: имя, где живёт прогресс, вход на других устройствах и история. */
export class AccountSheet {
  private readonly root: HTMLElement;
  private readonly status: HTMLElement;
  private readonly name: HTMLInputElement;
  private readonly places: Record<"device" | "server", { root: HTMLButtonElement; what: HTMLElement; when: HTMLElement }>;
  private readonly doors: Record<"telegram" | "device" | "link" | "out", HTMLButtonElement>;
  private readonly box: HTMLElement;
  private readonly code: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly entry: HTMLElement;
  private readonly entryName: HTMLElement;
  private readonly field: HTMLInputElement;
  private readonly choice: HTMLElement;
  private readonly keep: Record<Keep, { root: HTMLButtonElement; what: HTMLElement }>;
  private readonly shelf: HTMLElement;

  constructor(parent: HTMLElement, actions: AccountActions) {
    this.root = el("div", "sheet account", parent);
    const card = el("div", "panel", this.root);
    const head = el("div", "cup-head", card);
    el("div", "headline", head, "Профіль");
    this.status = el("b", "mark", head);

    const who = el("label", "field", card);
    el("span", "", who, "Ім'я для друзів");
    this.name = el("input", "", who);
    this.name.maxLength = NAME_LIMIT;
    this.name.autocomplete = "off";
    this.name.addEventListener("change", () => actions.rename(this.name.value));
    this.name.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.name.blur();
    });

    const both = el("div", "row places", card);
    const place = (where: "device" | "server", title: string) => {
      const root = button("second small", both, "", () => actions.useProgress(where));
      el("span", "", root, title);
      return { root, what: el("small", "", root), when: el("small", "", root) };
    };
    this.places = { device: place("device", "Цей пристрій"), server: place("server", "Сервер") };

    const doors = el("div", "row doors", card);
    this.doors = {
      telegram: button("second small", doors, "Увійти через Telegram", actions.loginTelegram),
      device: button("second small", doors, "Код для іншого пристрою", actions.askDevice),
      link: button("second small", doors, "Прив'язати Telegram", actions.askCode),
      out: button("second small", doors, "Вийти", sure(() => this.doors.out, "Вийти", "Точно вийти?", actions.signOut)),
    };

    this.box = el("div", "link-box", card);
    this.code = el("div", "title link-code", this.box);
    this.hint = el("div", "text", this.box);
    this.entry = el("label", "field", this.box);
    this.entryName = el("span", "", this.entry);
    this.field = el("input", "code", this.entry);
    this.field.maxLength = 12;
    this.field.autocomplete = "off";
    const enter = () => {
      if (this.field.value.trim()) actions.enterCode(this.field.value.trim());
    };
    this.field.addEventListener("keydown", (e) => {
      if (e.key === "Enter") enter();
    });
    button("second small", this.entry, "Далі", enter);

    this.choice = el("div", "choice", this.box);
    el("div", "text", this.choice, "Який прогрес залишити? Гроші не складаються, другий профіль більше не відкриється, а його гонки перейдуть до цього.");
    const row = el("div", "row", this.choice);
    const pick = (keep: Keep, title: string) => {
      const root = button("second small", row, "", () => actions.confirmLink(keep));
      el("span", "", root, title);
      return { root, what: el("small", "", root) };
    };
    this.keep = { browser: pick("browser", "З браузера"), telegram: pick("telegram", "З Telegram") };

    this.shelf = el("div", "row", card);
    button("second small", this.shelf, "Історія гонок", () => actions.records("races"));
    button("second small", this.shelf, "Локальний у архів", actions.archive);
    button("second small", this.shelf, "Архів", () => actions.records("archive"));

    button("go on", card, "Готово", actions.closeAccount);
  }

  show(on: boolean): void {
    this.root.classList.toggle("on", on);
    if (!on) this.field.value = "";
  }

  sync(v: AccountView): void {
    const known = v.name !== null;
    if (document.activeElement !== this.name) this.name.value = v.name ?? "";
    this.name.placeholder = known ? "" : "Сервер не відповідає";
    this.name.disabled = !known;
    setText(this.status, KEPT[v.kept]);
    this.status.dataset.kept = v.kept;

    const { device, server } = this.places;
    device.root.classList.toggle("on", v.kept === "device");
    server.root.classList.toggle("on", v.kept !== "device");
    setText(device.what, gist(v.device));
    setText(device.when, v.device.at === 0 ? "без перевірки сервером" : `змінено ${dateText(v.device.at)}`);
    setText(server.what, v.server ? gist(v.server) : "Не під'єднано");
    setText(server.when, v.savedAt === null ? "нагороди рахує сервер" : `синхронізовано ${dateText(v.savedAt)}`);

    this.doors.telegram.classList.toggle("off", !v.loginReady || v.inTelegram || v.linked);
    this.doors.device.classList.toggle("off", !known);
    this.doors.link.classList.toggle("off", !known || !v.telegramReady || v.inTelegram || v.linked);
    // Гость без Telegram после выхода потерял бы дорогу назад: ему сначала нужен код или вход.
    this.doors.out.classList.toggle("off", v.inTelegram || !(v.hasGuest || v.linked));

    setText(this.code, v.code?.text.replace(/(.{4})(?=.)/g, "$1 ") ?? "");
    this.code.classList.toggle("off", v.code === null);
    setText(this.hint, v.code ? CODE_HELP[v.code.use] : v.linked && !v.inTelegram ? "Telegram прив'язано: там і тут один профіль." : "");
    this.hint.classList.toggle("off", !this.hint.textContent);
    setText(this.entryName, v.inTelegram ? "Код із браузера" : "Код з іншого пристрою");
    this.entry.classList.toggle("off", v.choice !== null || v.code !== null || (v.inTelegram && !known));
    this.choice.classList.toggle("off", v.choice === null);
    if (v.choice) for (const side of ["browser", "telegram"] as const) setText(this.keep[side].what, gist(v.choice[side]));
    this.shelf.classList.toggle("off", !known);
  }
}
