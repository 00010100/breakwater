import type { Commands } from "../../game/sim/types";
import { type Action, actionOf, type KeyMap, PRESETS } from "./keymap";

/**
 * buttons — в левой половине экрана: левее середины между кнопками влево, правее вправо.
 * drag — палец в левой половине: руль поворачивается настолько, насколько он сдвинут.
 */
export type SteeringMode = "buttons" | "drag";

/** Сдвиг пальца для полного руля, CSS px. */
const DRAG_RANGE = 60;
/** Эти действия длятся, пока клавиша нажата. Остальные срабатывают один раз. */
const HELD: ReadonlySet<Action> = new Set<Action>(["left", "right", "brake"]);
/** Чем отвечает одно нажатие. */
const PRESS: Partial<Record<Action, "fire" | "trap" | "boost" | "reset">> = { front: "fire", rear: "trap", boost: "boost", reset: "reset" };

/** Нажатие вместе с Ctrl, Alt или Cmd — команда браузера или системы, а не игры. */
export const chord = (e: KeyboardEvent): boolean => e.ctrlKey || e.altKey || e.metaKey;

/** Касание не дальше этого от середины кнопки оружия считается нажатием на неё, CSS px. */
const WEAPON_REACH = 54;

/** Кнопки правой руки. Они только нарисованы, касания ловит canvas под ними. */
export interface WeaponPads {
  fire: HTMLElement;
  trap: HTMLElement;
  boost: HTMLElement;
  brake: HTMLElement;
}

/** Кнопки левой руки: граница между «влево» и «вправо» проходит посередине между ними. */
export interface SteerPads {
  left: HTMLElement;
  right: HTMLElement;
}

/** Клавишу нажали в поле ввода: это текст, а не управление. */
export const typing = (e: Event): boolean => (e.target as Partial<Element> | null)?.tagName === "INPUT";

interface Pointer {
  zone: "left" | "right" | "drag" | "brake" | "weapon" | "none";
  /** Откуда считается сдвиг в режиме drag. */
  anchor: number;
  x: number;
}

/**
 * Ввод браузера → буфер команд.
 * ПК: клавиши берутся из раскладки, которую выбрал игрок (keymap.ts).
 * Телефон: левая половина экрана — руль, правая — три слота и тормоз под ними.
 * Мимо кнопок справа тоже тормоз, но только на уровне оружия и ниже: промах
 * мимо верхнего слота не должен останавливать машину.
 * Каждый палец отслеживается по своему pointerId.
 */
export class BrowserInput {
  mode: SteeringMode;
  /** Действующая раскладка. */
  keymap: KeyMap = PRESETS.arrows;
  private listening = true;
  private readonly held = new Set<Action>();
  private readonly pointers = new Map<number, Pointer>();
  /** Что сделать в следующем такте: одно нажатие — одно действие. */
  private readonly requested = { reset: false, fire: false, trap: false, boost: false };
  private readonly target: HTMLElement;
  private readonly pads: WeaponPads;
  private readonly steer: SteerPads | undefined;

  constructor(target: HTMLElement, mode: SteeringMode, pads: WeaponPads, steer?: SteerPads) {
    this.target = target;
    this.mode = mode;
    this.pads = pads;
    this.steer = steer;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.clear);
    target.addEventListener("pointerdown", this.onPointerDown);
    target.addEventListener("pointermove", this.onPointerMove);
    target.addEventListener("pointerup", this.onPointerEnd);
    target.addEventListener("pointercancel", this.onPointerEnd);
    target.addEventListener("pointerleave", this.onPointerEnd);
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
    if (HELD.has(action)) this.held.add(action);
    const once = PRESS[action];
    if (once && !e.repeat) this.requested[once] = true;
  };

  private onKeyUp = (e: KeyboardEvent) => {
    // Пока держат Cmd, браузер не сообщает, что другие клавиши отпустили.
    if (e.key === "Meta") return this.held.clear();
    const action = actionOf(this.keymap, e.code);
    if (!action) return;
    this.held.delete(action);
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
  private weaponAt(e: PointerEvent): "fire" | "trap" | "boost" | null {
    const away = (pad: HTMLElement): number => {
      const r = pad.getBoundingClientRect();
      // Скрытая кнопка размера не имеет.
      if (r.width === 0) return Infinity;
      return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
    };
    let best: "fire" | "trap" | "boost" | null = null;
    let near = Math.min(WEAPON_REACH, away(this.pads.brake));
    for (const slot of ["fire", "trap", "boost"] as const) {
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

  private onPointerDown = (e: PointerEvent) => {
    if (!this.listening) return;
    const u = this.across(e.clientX);
    const weapon = u >= 0.5 ? this.weaponAt(e) : null;
    if (weapon) this.requested[weapon] = true;
    const zone = weapon
      ? "weapon"
      : u >= 0.5
        ? this.brakesAt(e) ? "brake" : "none"
        : this.mode === "drag"
          ? "drag"
          : this.side(e.clientX);
    this.pointers.set(e.pointerId, { zone, anchor: e.clientX, x: e.clientX });
  };

  private onPointerMove = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    if (p.zone === "drag") {
      // Точка отсчёта тянется за пальцем: обратный ход сразу поворачивает руль назад.
      p.anchor = Math.min(p.x + DRAG_RANGE, Math.max(p.x - DRAG_RANGE, p.anchor));
    } else if (p.zone === "left" || p.zone === "right") {
      // Большой палец может скользить с одной кнопки руля на другую.
      p.zone = this.side(e.clientX);
    }
  };

  private onPointerEnd = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
  };

  /** Сброс ввода: blur, пауза, возврат из фона, смена режима руля. */
  clear = () => {
    this.held.clear();
    this.pointers.clear();
    Object.assign(this.requested, { reset: false, fire: false, trap: false, boost: false });
  };

  /** Попросить вернуть машину на трассу в следующем такте. */
  requestReset(): void {
    this.requested.reset = true;
  }

  /** Заполняет команды текущего такта. */
  read(out: Commands): void {
    const { held } = this;
    let steer = 0;
    if (held.has("left")) steer -= 1;
    if (held.has("right")) steer += 1;
    let brake = held.has("brake");
    for (const p of this.pointers.values()) {
      if (p.zone === "left") steer -= 1;
      else if (p.zone === "right") steer += 1;
      else if (p.zone === "drag") steer += (p.x - p.anchor) / DRAG_RANGE;
      else if (p.zone === "brake") brake = true;
    }
    out.steer = Math.max(-1, Math.min(1, steer));
    out.brake = brake;
    Object.assign(out, this.requested);
    Object.assign(this.requested, { reset: false, fire: false, trap: false, boost: false });
  }
}
