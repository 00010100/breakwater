import { DRIFT } from "../../game/content/drift";
import type { Drift } from "../../game/sim/drift";
import { el } from "./dom";

/** Две риски у спидометра: занос заполняет их по очереди, ускорение гасит. */
export class DriftGauge {
  private readonly root: HTMLElement;
  private readonly fills: HTMLElement[];
  private readonly widths = ["", ""];

  constructor(parent: HTMLElement) {
    this.root = el("div", "skid", parent);
    this.fills = DRIFT.stages.map(() => el("i", "", el("div", "tick", this.root)));
  }

  frame(drift: Drift): void {
    const { on, sliding, time, boost, running } = drift;
    this.root.classList.toggle("on", on);
    if (!on) return;
    this.root.classList.toggle("busy", sliding || running > 0);
    this.root.classList.toggle("boost", running > 0 && !sliding);
    let from = 0;
    DRIFT.stages.forEach(({ hold }, i) => {
      const full = sliding ? (time - from) / (hold - from) : running > i ? boost / DRIFT.stages[running - 1].seconds : 0;
      from = hold;
      const width = `${Math.round(Math.min(1, Math.max(0, full)) * 100)}%`;
      if (width === this.widths[i]) return;
      this.widths[i] = width;
      this.fills[i].style.width = width;
      this.fills[i].classList.toggle("full", width === "100%");
    });
  }
}
