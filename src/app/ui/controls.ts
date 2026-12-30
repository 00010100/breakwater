import {
  type Action,
  ACTION_NAME,
  ACTIONS,
  assign,
  bindable,
  brakeKeys,
  conflictOf,
  type KeyMap,
  keyName,
  type KeySettings,
  mapOf,
  PAUSE_KEY,
  type SchemeId,
  SCHEMES,
} from "../platform/keymap";
import { chord, type SteeringMode } from "../platform/input";
import type { Settings } from "../settings";
import { button, Choice, el, setText } from "./dom";

type Tab = "keys" | "touch";
const TABS: readonly { id: Tab; name: string }[] = [
  { id: "keys", name: "Клавіатура" },
  { id: "touch", name: "Телефон" },
];
const STEERING: readonly { id: SteeringMode; name: string }[] = [
  { id: "buttons", name: "Кнопки" },
  { id: "drag", name: "Слайд" },
];
const DUMPING: readonly { id: "swipe" | "button"; name: string }[] = [
  { id: "swipe", name: "Свайп" },
  { id: "button", name: "І кнопка" },
];
const STEERING_TEXT: Record<SteeringMode, string> = {
  buttons: "Кермо: дві кнопки ліворуч. Палець може ковзати з однієї на другу.",
  drag: "Кермо: поклади палець ліворуч і веди. Що далі зсунув, то сильніше поворот.",
};

/** Клавиша с подписью для подсказок: в HUD, обучении и на паузе они одни и те же. */
export type Hint = readonly [keys: readonly string[], text: string];

/** Что чем делают. front и rear — как называется то, что стоит на машине. */
export function keyHints(map: KeyMap, front: string, rear: string): Hint[] {
  const key = (a: Action) => keyName(map[a]);
  return [
    [[key("left"), key("right")], "кермо"],
    [brakeKeys(map).map(keyName), "гальмо"],
    [[key("front")], front],
    [[key("rear")], rear],
    [[key("boost")], "предмет"],
    [[key("dump")], "викинути"],
  ];
}

export interface ControlsActions {
  setKeys(keys: KeySettings): void;
  chooseScheme(scheme: SchemeId): void;
  resetKeys(): void;
  chooseSteering(mode: SteeringMode): void;
  setDumpButton(on: boolean): void;
  closeControls(): void;
}

/** Налаштування → Керування: раскладка клавиш и руль на телефоне. */
export class ControlsSheet {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly tabs: Choice<Tab>;
  private readonly panes: Record<Tab, HTMLElement>;
  private readonly scheme: Choice<SchemeId>;
  private readonly binds: Record<Action, { root: HTMLButtonElement; key: HTMLElement }>;
  private readonly tip: HTMLElement;
  private readonly clash: HTMLElement;
  private readonly clashText: HTMLElement;
  private readonly steering: Choice<SteeringMode>;
  private readonly steeringText: HTMLElement;
  private readonly dumping: Choice<"swipe" | "button">;
  private readonly actions: ControlsActions;
  private tab: Tab;
  private keys: KeySettings;
  /** Для какого действия ждём клавишу. */
  private waiting: Action | null = null;
  /** Клавиша занята: ждём, что решит игрок. */
  private wanted: { action: Action; code: string } | null = null;
  /** Почему прошлая клавиша не подошла. */
  private refusal = "";
  private news = false;
  private shown = false;

  constructor(parent: HTMLElement, keys: KeySettings, touch: boolean, actions: ControlsActions) {
    this.actions = actions;
    this.keys = keys;
    this.tab = touch ? "touch" : "keys";
    this.root = el("div", "sheet controls", parent);
    const card = el("div", "panel", this.root);
    const head = el("div", "head", card);
    this.title = el("div", "headline", head, "Керування");
    this.tabs = new Choice(head, "Чим керуєш", TABS, (tab) => {
      this.tab = tab;
      this.cancel();
    });

    const keyboard = el("div", "binding", card);
    this.scheme = new Choice(keyboard, "Розкладка", SCHEMES, (id) => {
      this.cancel();
      actions.chooseScheme(id);
    });
    const list = el("div", "options wide", keyboard);
    const row = (name: string, onClick: () => void) => {
      const root = button("option bind", list, "", onClick);
      el("span", "", root, name);
      return { root, key: el("kbd", "", root) };
    };
    this.binds = Object.fromEntries(ACTIONS.map((a) => [a, row(ACTION_NAME[a], () => this.wait(a))])) as typeof this.binds;
    const pause = row(ACTION_NAME.pause, () => undefined);
    pause.root.disabled = true;
    setText(pause.key, keyName(PAUSE_KEY));

    this.tip = el("div", "text tip", keyboard);
    this.clash = el("div", "clash", keyboard);
    this.clashText = el("div", "text", this.clash);
    button("second small", this.clash, "Поміняти місцями", () => this.swap());
    button("second small", this.clash, "Скасувати", () => this.cancel());

    const touchPane = el("div", "binding", card);
    this.steering = new Choice(touchPane, "Кермо на телефоні", STEERING, actions.chooseSteering);
    this.steeringText = el("div", "text", touchPane);
    this.dumping = new Choice(touchPane, "Викинути предмет", DUMPING, (id) => actions.setDumpButton(id === "button"));
    el("div", "text", touchPane, "Торкнись предмета, щоб застосувати його, проведи від нього вниз, щоб викинути. Поруч зброя і гальмо, газ автоматичний.");
    this.panes = { keys: keyboard, touch: touchPane };

    const foot = el("div", "row", card);
    button("second small", foot, "Відновити стандартні", () => {
      this.cancel();
      actions.resetKeys();
    });
    button("go", foot, "Готово", actions.closeControls);
    window.addEventListener("keydown", this.catch, true);
    this.draw();
  }

  get open(): boolean {
    return this.shown;
  }

  /** Ждём клавишу: сейчас она ни для чего другого не годится. */
  get waitingKey(): boolean {
    return this.waiting !== null || this.wanted !== null;
  }

  private wait(action: Action): void {
    this.cancel();
    this.waiting = action;
    this.draw();
  }

  /** Забыть незаконченное назначение. */
  cancel(): void {
    this.waiting = null;
    this.wanted = null;
    this.refusal = "";
    this.draw();
  }

  private swap(): void {
    if (this.wanted) this.actions.setKeys(assign(this.keys, this.wanted.action, this.wanted.code));
    this.cancel();
  }

  /** Раньше всех остальных: нажатая клавиша не должна ничего запустить. */
  private catch = (e: KeyboardEvent): void => {
    if (!this.shown || !this.waitingKey || chord(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (e.code === PAUSE_KEY) return this.cancel();
    const action = this.waiting;
    if (action === null) return;
    if (!bindable(e.code)) {
      this.refusal = "Ця клавіша потрібна браузеру. Обери іншу";
      return this.draw();
    }
    if (conflictOf(this.keys, action, e.code)) {
      this.wanted = { action, code: e.code };
      this.waiting = null;
      return this.draw();
    }
    this.actions.setKeys(assign(this.keys, action, e.code));
    this.cancel();
  };

  sync(s: Settings): void {
    this.keys = s.keys;
    this.scheme.sync(s.keys.scheme);
    this.steering.sync(s.steering);
    this.dumping.sync(s.dumpButton ? "button" : "swipe");
    setText(this.steeringText, STEERING_TEXT[s.steering]);
    this.draw();
  }

  /** news — открыто само: после обновления клавиши стали другими. */
  show(on: boolean, news = false): void {
    if (!on && this.shown) this.cancel();
    if (news && !this.news) this.tab = "keys";
    this.shown = on;
    this.news = news;
    this.root.classList.toggle("on", on);
    if (on) this.draw();
  }

  private draw(): void {
    const map = mapOf(this.keys);
    this.tabs.sync(this.tab);
    for (const { id } of TABS) this.panes[id].classList.toggle("on", id === this.tab);
    setText(this.title, this.news ? "Пробіл тепер гальмує" : "Керування");
    this.tabs.root.classList.toggle("off", this.news);
    for (const a of ACTIONS) {
      const { root, key } = this.binds[a];
      root.classList.toggle("waiting", a === this.waiting);
      setText(key, a === this.waiting ? "Натисніть клавішу" : keyName(map[a]));
    }
    const { wanted } = this;
    this.tip.classList.toggle("off", wanted !== null);
    this.clash.classList.toggle("on", wanted !== null);
    setText(this.tip, this.refusal || (this.waiting ? "Esc скасовує" : this.news ? this.attack(map) : "Натисни на дію, щоб змінити клавішу"));
    if (wanted) setText(this.clashText, `«${keyName(wanted.code)}» вже має дію «${ACTION_NAME[actionAt(map, wanted.code)]}»`);
  }

  private attack(map: KeyMap): string {
    return `Атака: ${keyName(map.front)} спереду, ${keyName(map.rear)} ззаду. Розкладку можна змінити тут.`;
  }
}

const actionAt = (map: KeyMap, code: string): Action => ACTIONS.find((a) => map[a] === code)!;
