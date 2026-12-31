import { el, setText } from "./dom";

const TOAST_SECONDS = 2.6;

/** Короткое сообщение поверх меню и шторка на время загрузки трассы. */
export class Notice {
  private readonly toast: HTMLElement;
  private readonly veil: HTMLElement;
  private readonly text: HTMLElement;
  private timer = 0;

  constructor(parent: HTMLElement) {
    this.toast = el("div", "toast", parent);
    this.toast.setAttribute("role", "status");
    this.veil = el("div", "veil", parent);
    el("div", "logo", this.veil, "BREAKWATER");
    this.text = el("div", "text", this.veil);
  }

  say(text: string, tone: "" | "good" | "bad" = ""): void {
    setText(this.toast, text);
    this.toast.className = `toast on ${tone}`;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => (this.toast.className = "toast"), TOAST_SECONDS * 1000);
  }

  /** null — загрузка кончилась. */
  busy(text: string | null): void {
    this.veil.classList.toggle("on", text !== null);
    if (text !== null) setText(this.text, text);
  }
}
