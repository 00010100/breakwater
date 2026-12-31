import { mapOf, SCHEMES } from "../platform/keymap";
import type { Place, Session } from "../session";
import type { Quality, Settings } from "../settings";
import { CAMERA_NAME, distanceText } from "./cameraSheet";
import { keyHints, STEERING_NAME } from "./controls";
import { button, el, icon, setText, sure } from "./dom";
import { ICONS } from "./icons";

const QUALITY: Record<Quality, string> = { auto: "Авто", simple: "Проста", full: "Повна" };

export interface SheetActions {
  resume(): void;
  restart(): void;
  garage(): void;
  /** Закончить заезд, не доезжая: все соперники уже финишировали. */
  retire(): void;
  /** Закрыть настройки, открытые из меню. */
  close(): void;
  toggleSound(): void;
  toggleDrift(): void;
  learnDrift(): void;
  /** Клавиши и руль на телефоне. */
  controls(): void;
  /** Вид, дистанция и динамический кадр. */
  camera(): void;
  nextQuality(): void;
  toggleDebug(): void;
  /** Тестовый режим: всё открыто и ничего не стоит. */
  toggleFree(): void;
  resetProgress(): void;
  /** Имя, сервер, Telegram. */
  account(): void;
}

/** Пауза и настройки, а ещё просьба повернуть экран. */
export class Sheet {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly moves: HTMLElement;
  private readonly resume: HTMLButtonElement;
  private readonly retire: HTMLButtonElement;
  private readonly stakes: HTMLElement;
  private readonly restart: HTMLButtonElement;
  private readonly quit: HTMLButtonElement;
  private readonly done: HTMLElement;
  private readonly list: HTMLElement;
  private readonly rows: Record<"account" | "sound" | "controls" | "drift" | "lesson" | "camera" | "quality" | "debug" | "free" | "wipe", HTMLElement>;
  private readonly turn: HTMLElement;
  /** Клавиши под рукой, пока стоим на паузе. */
  private readonly hints: HTMLElement;

  constructor(parent: HTMLElement, actions: SheetActions) {
    this.root = el("div", "sheet", parent);
    const card = el("div", "panel", this.root);
    this.title = el("div", "headline", card);
    this.stakes = el("div", "text stakes", card);
    const body = el("div", "columns", card);
    this.moves = el("div", "moves", body);
    this.resume = button("go", this.moves, "", actions.resume);
    this.retire = button("second", this.moves, "Завершити заїзд", actions.retire);
    this.restart = button("second", this.moves, "Почати заново", actions.restart);
    this.quit = button("second", this.moves, "У гараж", actions.garage);
    const list = el("div", "options", body);
    this.list = list;
    const row = (name: string, onClick: () => void): HTMLElement => {
      const node = button("option", list, "", onClick);
      el("span", "", node, name);
      return el("b", "", node);
    };
    this.rows = {
      account: row("Профіль", actions.account),
      sound: row("Звук", actions.toggleSound),
      controls: row("Керування", actions.controls),
      drift: row("Дрифт", actions.toggleDrift),
      lesson: row("Урок дрифту", actions.learnDrift),
      camera: row("Камера", actions.camera),
      quality: row("Графіка", actions.nextQuality),
      debug: row("Відладка", actions.toggleDebug),
      free: row("Вільний вибір", actions.toggleFree),
      wipe: row("Почати з нуля", sure(() => this.rows.wipe, "Скинути", "Точно? Ще раз", actions.resetProgress)),
    };
    this.rows.drift.parentElement!.title = "У повороті коротко натисни гальмо і кермуй далі. За занос машина розганяється на виході.";
    this.rows.free.parentElement!.title = "Усе відкрито і безкоштовно. Звичайний прогрес зберігається окремо.";
    setText(this.rows.wipe, "Скинути");
    setText(this.rows.lesson, "Почати");
    this.hints = el("div", "text hints", card);
    this.done = button("go", card, "Готово", actions.close);

    this.turn = el("div", "sheet turn", parent);
    const ask = el("div", "panel", this.turn);
    icon(ICONS.turn, ask, "big");
    el("div", "headline touch", ask, "Поверни телефон");
    el("div", "headline mouse", ask, "Розшир вікно");
    el("div", "text", ask, "Заїзд іде горизонтально: так видно, що попереду.");
    button("second", ask, "У гараж", actions.garage);
  }

  /** who — чей сейчас прогресс. armed — что стоит на машине. touch — клавиатуры нет. */
  sync(s: Settings, who: string, armed: readonly [string, string], touch: boolean): void {
    setText(this.hints, keyHints(mapOf(s.keys), ...armed).map(([keys, text]) => `${keys.join(" ")} ${text}`).join(" · "));
    setText(this.rows.account, who);
    setText(this.rows.free, s.free ? "Увімкнено" : "Вимкнено");
    setText(this.rows.sound, s.sound ? "Увімкнено" : "Вимкнено");
    setText(this.rows.controls, touch ? STEERING_NAME[s.steering] : SCHEMES.find((q) => q.id === s.keys.scheme)!.name);
    setText(this.rows.drift, s.drift ? "Увімкнено" : "Вимкнено");
    setText(this.rows.camera, `${CAMERA_NAME[s.camera]}${s.camera === "chase" && s.distance !== 1 ? ` ${distanceText(s.distance)}` : ""}`);
    setText(this.rows.quality, QUALITY[s.quality]);
    setText(this.rows.debug, s.debug ? "Так" : "Ні");
  }

  /**
   * settings — настройки открыты из меню, а не паузой. shared — едем с другом, гонку не остановить.
   * stakes — игрок остался на трассе один и может закончить заезд: что он при этом теряет.
   */
  show(session: Session, settings: boolean, shared: boolean, stakes: string | null = null): void {
    const place: Place = session.place;
    const paused = session.paused && !session.turnScreen;
    this.root.classList.toggle("on", paused || (settings && place !== "race"));
    this.moves.classList.toggle("on", paused);
    this.hints.classList.toggle("on", paused);
    this.list.classList.toggle("wide", !paused);
    this.done.classList.toggle("on", !paused);
    // Посреди заезда профиль не меняется.
    for (const row of [this.rows.account, this.rows.free, this.rows.wipe, this.rows.lesson]) row.parentElement!.classList.toggle("off", paused);
    this.restart.classList.toggle("off", shared);
    setText(this.quit, shared ? "Вийти з гонки" : "У гараж");
    setText(this.title, !paused ? "Налаштування" : shared ? "Онлайн-заїзд триває" : stakes ? "Усі суперники фінішували" : "Пауза");
    setText(this.resume, stakes ? "Доїхати" : "Продовжити");
    this.retire.classList.toggle("off", stakes === null);
    this.stakes.classList.toggle("on", paused && stakes !== null);
    setText(this.stakes, stakes ?? "");
    this.turn.classList.toggle("on", session.turnScreen);
  }
}
