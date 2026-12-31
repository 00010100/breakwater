import type { StickState } from "../platform/stick";
import { el, setText } from "./dom";

/** На столько ручка отходит от середины, CSS px. Ход пальца бывает и короче, и длиннее. */
const REACH = 48;
/** Половина основания: ближе к краю экрана рисуем его сдвинутым, а палец считаем как есть. */
const HALF = { x: 74, y: 30 };

/**
 * Рисунок стика: основание там, где лёг палец, ручка идёт за ним. Пока палец не
 * лежит, стик стоит в углу полупрозрачным ориентиром.
 */
export class StickView {
  readonly root: HTMLElement;
  private readonly base: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly label: HTMLElement;
  private shown = "";

  constructor(parent: HTMLElement) {
    this.root = el("div", "stick", parent);
    this.base = el("div", "stick-base", this.root);
    this.knob = el("i", "stick-knob", this.base);
    this.label = el("span", "label", this.base, "веди пальцем");
  }

  draw(state: StickState | null): void {
    const next = state ? `${state.x} ${state.y} ${state.shift}` : "";
    if (next === this.shown) return;
    this.shown = next;
    this.root.classList.toggle("held", state !== null);
    setText(this.label, state?.cramped ? "торкнись далі від краю" : "веди пальцем");
    if (!state) {
      this.base.style.transform = this.knob.style.transform = "";
      return;
    }
    const home = this.root.getBoundingClientRect();
    const at = (v: number, half: number, size: number) => Math.min(size - half, Math.max(half, v));
    const x = at(state.x, HALF.x, window.innerWidth) - home.left - home.width / 2;
    const y = at(state.y, HALF.y, window.innerHeight) - home.top - home.height / 2;
    this.base.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    this.knob.style.transform = `translate(${(state.shift * REACH).toFixed(1)}px, 0px)`;
  }
}
