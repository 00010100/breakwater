import { CAMERA_MODES, type CameraMode, DISTANCE_RANGE, DISTANCES, USUAL_DISTANCE } from "../../game/render/camera";
import type { Settings } from "../settings";
import { button, Choice, el, setText } from "./dom";

export const CAMERA_NAME: Record<CameraMode, string> = {
  iso: "Ізометрія",
  chase: "За машиною",
  calm: "Спокійна",
  far: "Здалеку",
  top: "Зверху",
  slow: "Плавний поворот",
  turn: "Швидкий поворот",
};

export interface CameraActions {
  chooseCamera(mode: CameraMode): void;
  /** live — палец ещё на ползунке: настройку пока не записывать. */
  setDistance(value: number, live: boolean): void;
  setTied(on: boolean): void;
  setDynamic(on: boolean): void;
  setStreaks(on: boolean): void;
  closeCamera(): void;
}

/** «1,05×» */
export const distanceText = (value: number): string => `${value.toFixed(2).replace(".", ",")}×`;

/** simple — простая графика этого всё равно не показывает. */
const onOff = (on: boolean, simple: boolean): string => (!on ? "Вимкнено" : simple ? "Вимкнено простою графікою" : "Увімкнено");

/** Камера: вид, дистанция вида сзади и динамический кадр. За панелью виден сам заезд. */
export class CameraSheet {
  private readonly root: HTMLElement;
  private readonly card: HTMLElement;
  private readonly modes: Choice<CameraMode>;
  private readonly reach: HTMLElement;
  private readonly presets: Choice<string>;
  private readonly slider: HTMLInputElement;
  private readonly value: HTMLElement;
  private readonly tip: HTMLElement;
  private readonly reset: HTMLButtonElement;
  private readonly tied: HTMLElement;
  private isTied = true;
  private readonly dynamic: HTMLElement;
  private isDynamic = false;
  private readonly streaks: HTMLElement;
  private hasStreaks = false;

  constructor(parent: HTMLElement, actions: CameraActions) {
    this.root = el("div", "sheet camera", parent);
    const card = el("div", "panel", this.root);
    this.card = card;
    el("div", "headline", card, "Камера");
    this.modes = new Choice(card, "Вид", CAMERA_MODES.map((id) => ({ id, name: CAMERA_NAME[id] })), actions.chooseCamera);
    this.modes.root.classList.add("many");

    this.reach = el("div", "reach", card);
    const head = el("div", "head", this.reach);
    el("span", "", head, "Відстань");
    this.slider = el("input", "slider", head);
    Object.assign(this.slider, { type: "range", min: String(DISTANCE_RANGE.min), max: String(DISTANCE_RANGE.max), step: String(DISTANCE_RANGE.step) });
    this.slider.setAttribute("aria-label", "Відстань до машини");
    this.slider.addEventListener("input", () => actions.setDistance(Number(this.slider.value), true));
    this.slider.addEventListener("change", () => {
      actions.setDistance(Number(this.slider.value), false);
      this.slider.blur();
    });
    this.value = el("b", "", head);
    this.presets = new Choice(this.reach, "Відстань", DISTANCES, (id) => actions.setDistance(DISTANCES.find((d) => d.id === id)!.value, false));
    this.tip = el("div", "text wheel-tip", this.reach);

    const hold = button("option", card, "", () => actions.setTied(!this.isTied));
    el("span", "", hold, "Прив'язка до машини");
    this.tied = el("b", "", hold);
    const row = button("option", card, "", () => actions.setDynamic(!this.isDynamic));
    el("span", "", row, "Динамічна камера");
    this.dynamic = el("b", "", row);
    const lines = button("option", card, "", () => actions.setStreaks(!this.hasStreaks));
    el("span", "", lines, "Смуги по краях");
    this.streaks = el("b", "", lines);

    const foot = el("div", "row", card);
    this.reset = button("second small", foot, "Скинути", () => actions.setDistance(USUAL_DISTANCE, false));
    button("go", foot, "Готово", actions.closeCamera);
  }

  /** simple — графика упрощена: кадр не расширяется в любом случае. */
  sync(s: Settings, simple: boolean): void {
    this.modes.sync(s.camera);
    const behind = s.camera === "chase";
    this.reach.classList.toggle("idle", !behind);
    this.tip.classList.toggle("mouse-only", behind);
    this.presets.sync(DISTANCES.find((d) => d.value === s.distance)?.id ?? "", !behind);
    this.slider.disabled = !behind;
    if (this.slider.value !== String(s.distance)) this.slider.value = String(s.distance);
    setText(this.value, distanceText(s.distance));
    setText(this.tip, behind ? "У заїзді: коліщатко миші або = і −" : "Лише для виду «За машиною»");
    this.reset.disabled = !behind || s.distance === USUAL_DISTANCE;
    this.isTied = s.tied;
    setText(this.tied, s.tied ? "Міцна" : "М'яка");
    this.isDynamic = s.dynamic;
    setText(this.dynamic, onOff(s.dynamic, simple));
    this.hasStreaks = s.streaks;
    setText(this.streaks, onOff(s.streaks, simple));
  }

  show(on: boolean): void {
    this.root.classList.toggle("on", on);
  }

  /** Сколько экрана справа занимает панель, 0–1. */
  get share(): number {
    const { width } = this.card.getBoundingClientRect();
    return width / Math.max(1, window.innerWidth);
  }
}
