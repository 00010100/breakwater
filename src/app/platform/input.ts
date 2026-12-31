import type { Commands } from "../../game/sim/types";
import { type Action, actionOf, type KeyMap, PRESETS } from "./keymap";
import { Stick } from "./stick";

/**
 * buttons — в левой половине экрана: левее середины между кнопками влево, правее вправо.
 * stick — стик появляется там, где палец коснулся левой нижней части экрана.
 */
export type SteeringMode = "buttons" | "stick";

/** Эти действия длятся, пока клавиша нажата. Остальные срабатывают один раз. */
const HELD: ReadonlySet<Action> = new Set<Action>(["left", "right", "brake", "brake2"]);
type Press = "fire" | "trap" | "boost" | "dump" | "reset";
/** Чем отвечает одно нажатие. */
const PRESS: Partial<Record<Action, Press>> = { front: "fire", rear: "trap", boost: "boost", dump: "dump", reset: "reset" };
const nothing = (): Record<Press, boolean> => ({ reset: false, fire: false, trap: false, boost: false, dump: false });

/** Нажатие вместе с Ctrl, Alt или Cmd — команда браузера или системы, а не игры. */
export const chord = (e: KeyboardEvent): boolean => e.ctrlKey || e.altKey || e.metaKey;

/** Касание не дальше этого от середины кнопки оружия считается нажатием на неё, CSS px. */
const WEAPON_REACH = 54;
/** Столько вниз от предмета — уже не нажатие, а сброс, CSS px. */
export const DUMP_SWIPE = 36;

/** Кнопки правой руки. Они только нарисованы, касания ловит canvas под ними. */
export interface WeaponPads {
  fire: HTMLElement;
  trap: HTMLElement;
  boost: HTMLElement;
  brake: HTMLElement;
  /** Отдельная кнопка сброса предмета: её включают в настройках. */
  dump?: HTMLElement;
}

/** Кнопки левой руки: граница между «влево» и «вправо» проходит посередине между ними. */
export interface SteerPads {
  left: HTMLElement;
  right: HTMLElement;
  /** Где начинается стик: левая часть экрана без верхней четверти и отступов системы. */
  zone?: HTMLElement;
}

/** Клавишу нажали в поле ввода: это текст, а не управление. */
export const typing = (e: Event): boolean => (e.target as Partial<Element> | null)?.tagName === "INPUT";

interface Pointer {
  zone: "left" | "right" | "stick" | "brake" | "weapon" | "item" | "none";
  /** Где палец коснулся экрана. */
  top: number;
}

/**
 * Ввод браузера → буфер команд.
 * ПК: клавиши берутся из раскладки, которую выбрал игрок (keymap.ts).
 * Телефон: левая половина экрана — руль, правая — три слота и тормоз под ними.
 * Мимо кнопок справа тоже тормоз, но только на уровне оружия и ниже: промах
 * мимо верхнего слота не должен останавливать машину.
 * Предмет срабатывает, когда палец отпустили: до этого его можно выбросить,
 * если провести вниз.
 * Каждый палец отслеживается по своему pointerId и до отпускания делает то, с
 * чего начал: палец руля, заехав на кнопки, не выстрелит.
 */
export class BrowserInput {
  mode: SteeringMode;
  /** Действующая раскладка. */
  keymap: KeyMap = PRESETS.arrows;
  private listening = true;
  /** Какие клавиши сейчас нажаты, по физическому коду: у тормоза их две. */
  private readonly held = new Set<string>();
  private readonly pointers = new Map<number, Pointer>();
  /** Что сделать в следующем такте: одно нажатие — одно действие. */
  private readonly requested = nothing();
  private readonly target: HTMLElement;
  private readonly pads: WeaponPads;
  private readonly steer: SteerPads | undefined;
  readonly stick = new Stick("standard");

  constructor(target: HTMLElement, mode: SteeringMode, pads: WeaponPads, steer?: SteerPads) {
    this.target = target;
    this.mode = mode;
    this.pads = pads;
    this.steer = steer;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.clear);
    // Экран повернули: под пальцем уже другое место.
    window.addEventListener("orientationchange", this.clear);
    target.addEventListener("pointerdown", this.onPointerDown);
    target.addEventListener("pointermove", this.onPointerMove);
    target.addEventListener("pointerup", this.onPointerUp);
    target.addEventListener("pointercancel", this.onPointerLost);
    target.addEventListener("lostpointercapture", this.onPointerLost);
    target.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  /** Заезд слушает игрока. В меню и на паузе команды не копятся, а нажатое отпускается. */
  get active(): boolean {
    return this.listening;
  }

  set active(on: boolean) {
    if (this.listening && !on) this.clear();
    this.listening = on;
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.listening || typing(e) || chord(e)) return;
    const action = actionOf(this.keymap, e.code);
    if (!action) return;
    // Пробел не прокручивает страницу и не нажимает кнопку, на которой остался фокус.
    e.preventDefault();
    if (HELD.has(action)) this.held.add(e.code);
    const once = PRESS[action];
    if (once && !e.repeat) this.requested[once] = true;
  };

  private onKeyUp = (e: KeyboardEvent) => {
    // Пока держат Cmd, браузер не сообщает, что другие клавиши отпустили.
    if (e.key === "Meta") return this.held.clear();
    this.held.delete(e.code);
    if (!actionOf(this.keymap, e.code)) return;
    if (this.listening && !typing(e)) e.preventDefault();
  };

  /** Положение по ширине экрана, 0–1. */
  private across(clientX: number): number {
    const rect = this.target.getBoundingClientRect();
    return (clientX - rect.left) / Math.max(1, rect.width);
  }

  /** Влево или вправо: по середине между нарисованными кнопками руля. */
  private side(clientX: number): "left" | "right" {
    const a = this.steer?.left.getBoundingClientRect();
    const b = this.steer?.right.getBoundingClientRect();
    // Кнопки не показаны: делим левую половину экрана пополам.
    if (!a || !b || a.width === 0 || b.width === 0) return this.across(clientX) < 0.25 ? "left" : "right";
    return clientX < (a.left + a.right + b.left + b.right) / 4 ? "left" : "right";
  }

  /** На какую кнопку слота пришлось касание. null — ни на какую. */
  private weaponAt(e: PointerEvent): Exclude<Press, "reset"> | null {
    const away = (pad: HTMLElement | undefined): number => {
      const r = pad?.getBoundingClientRect();
      // Скрытая кнопка размера не имеет.
      if (!r || r.width === 0) return Infinity;
      return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
    };
    let best: Exclude<Press, "reset"> | null = null;
    let near = Math.min(WEAPON_REACH, away(this.pads.brake));
    for (const slot of ["fire", "trap", "boost", "dump"] as const) {
      const d = away(this.pads[slot]);
      if (d < near) [best, near] = [slot, d];
    }
    return best;
  }

  /** Касание справа мимо кнопок — тормоз. Выше оружия, рядом с верхним слотом, — ничего. */
  private brakesAt(e: PointerEvent): boolean {
    const { brake, fire } = this.pads;
    // Кнопка тормоза есть только на телефоне.
    return brake.getBoundingClientRect().width === 0 || e.clientY >= fire.getBoundingClientRect().top;
  }

  /** Палец лёг туда, где начинается стик. */
  private inZone(e: PointerEvent): boolean {
    const r = this.steer?.zone?.getBoundingClientRect();
    if (!r || r.width === 0) return this.across(e.clientX) < 0.42;
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.listening) return;
    // Палец остаётся нашим, даже если уедет с холста: отпускание не потеряется.
    try {
      this.target.setPointerCapture(e.pointerId);
    } catch {
      // Палец уже отняли, или это проверка без настоящего касания.
    }
    const u = this.across(e.clientX);
    const weapon = u >= 0.5 ? this.weaponAt(e) : null;
    if (weapon && weapon !== "boost") this.requested[weapon] = true;
    const zone = weapon
      ? weapon === "boost" ? "item" : "weapon"
      : u >= 0.5
        ? this.brakesAt(e) ? "brake" : "none"
        : this.mode === "stick"
          ? this.takeStick(e) ? "stick" : "none"
          : this.side(e.clientX);
    this.pointers.set(e.pointerId, { zone, top: e.clientY });
  };

  private takeStick(e: PointerEvent): boolean {
    const { left, right } = this.target.getBoundingClientRect();
    return this.inZone(e) && this.stick.press(e.pointerId, e.clientX, e.clientY, left, right);
  }

  private onPointerMove = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    if (p.zone === "stick") this.stick.move(e.pointerId, e.clientX);
    else if (p.zone === "left" || p.zone === "right") {
      // Большой палец может скользить с одной кнопки руля на другую.
      p.zone = this.side(e.clientX);
    } else if (p.zone === "item" && e.clientY - p.top >= DUMP_SWIPE) {
      // Предмет выброшен: на отпускании он уже не сработает.
      this.requested.dump = true;
      p.zone = "weapon";
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    // Последний отрезок свайпа мог прийти сразу с отпусканием.
    this.onPointerMove(e);
    if (this.pointers.get(e.pointerId)?.zone === "item") this.requested.boost = true;
    this.onPointerLost(e);
  };

  /** Палец отняла система: жест не закончен и ничего не делает. */
  private onPointerLost = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    this.stick.release(e.pointerId);
  };

  /** Сброс ввода: blur, пауза, возврат из фона, смена режима руля. */
  clear = () => {
    this.held.clear();
    this.pointers.clear();
    this.stick.clear();
    Object.assign(this.requested, nothing());
  };

  /** Попросить вернуть машину на трассу в следующем такте. */
  requestReset(): void {
    this.requested.reset = true;
  }

  /** Заполняет команды текущего такта. */
  read(out: Commands): void {
    const down = (action: Action) => this.held.has(this.keymap[action]);
    let steer = 0;
    if (down("left")) steer -= 1;
    if (down("right")) steer += 1;
    // Две клавиши тормоза равноправны: держит любая, вместе они не сильнее.
    let brake = down("brake") || down("brake2");
    for (const p of this.pointers.values()) {
      if (p.zone === "left") steer -= 1;
      else if (p.zone === "right") steer += 1;
      else if (p.zone === "brake") brake = true;
    }
    steer += this.stick.steer;
    out.steer = Math.max(-1, Math.min(1, steer));
    out.brake = brake;
    Object.assign(out, this.requested);
    Object.assign(this.requested, nothing());
  }
}
