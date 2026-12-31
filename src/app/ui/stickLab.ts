import { Stick, type StickFeel } from "../platform/stick";
import { button, el, setText } from "./dom";
import { StickView } from "./stick";

/** Полигон стика в настройках: та же ручка и та же кривая, что в заезде, и число поворота. */
export class StickLab {
  readonly root: HTMLElement;
  private readonly stick = new Stick("standard");
  private readonly view: StickView;
  private readonly fill: HTMLElement;
  private readonly value: HTMLElement;

  constructor(parent: HTMLElement, onReset: () => void) {
    this.root = el("div", "stick-lab", parent);
    const field = el("div", "stick-field", this.root);
    this.view = new StickView(field);
    const side = el("div", "stick-read", this.root);
    this.value = el("b", "", side, "0%");
    this.fill = el("i", "", el("div", "stick-bar", side));
    button("second small", side, "Скинути", () => {
      this.clear();
      onReset();
    });

    const mine = (work: (e: PointerEvent) => void) => (e: PointerEvent) => {
      work(e);
      this.draw();
    };
    field.addEventListener("pointerdown", mine((e) => {
      field.setPointerCapture?.(e.pointerId);
      const { left, right } = field.getBoundingClientRect();
      this.stick.press(e.pointerId, e.clientX, e.clientY, left, right);
    }));
    field.addEventListener("pointermove", mine((e) => this.stick.move(e.pointerId, e.clientX)));
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) field.addEventListener(type, mine((e) => this.stick.release(e.pointerId)));
  }

  sync(on: boolean, feel: StickFeel, visible: boolean): void {
    this.root.classList.toggle("on", on);
    this.view.root.classList.toggle("blind", !visible);
    this.stick.feel = feel;
  }

  clear(): void {
    this.stick.clear();
    this.draw();
  }

  private draw(): void {
    const { steer, state } = this.stick;
    this.view.draw(state);
    const percent = Math.round(steer * 100);
    setText(this.value, percent > 0 ? `+${percent}%` : percent < 0 ? `−${-percent}%` : "0%");
    this.fill.style.left = `${50 + Math.min(0, steer) * 50}%`;
    this.fill.style.width = `${Math.abs(steer) * 50}%`;
  }
}
