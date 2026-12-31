import { DRIFT } from "../../game/content/drift";
import type { Drift } from "../../game/sim/drift";
import { el } from "./dom";

/** Две риски у спидометра: занос заполняет их по очереди, ускорение гасит. */
export class DriftGauge {
  private readonly root: HTMLElement;
  private readonly fills: HTMLElement[];
  private readonly widths = ["", ""];
  /** Ускорение, которое работало на прошлом кадре, и сколько его оставалось. */
  private was = { running: 0, boost: 0 };

  constructor(parent: HTMLElement) {
    this.root = el("div", "skid", parent);
    this.fills = DRIFT.stages.map(() => el("i", "", el("div", "tick", this.root)));
  }

  /** Возвращает уровень ускорения, которое включилось в этом кадре. 0 — ничего нового. */
  frame(drift: Drift): number {
    const { on, sliding, time, boost, running } = drift;
    this.root.classList.toggle("on", on);
    if (!on) return 0;
    const won = running > 0 && (this.was.running === 0 || boost > this.was.boost) ? running : 0;
    this.was = { running, boost };
    // Вспышка — за второй уровень, она короткая и только на самой шкале.
    if (won === 2) this.root.classList.add("perfect");
    else if (running === 0) this.root.classList.remove("perfect");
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
    return won;
  }
}
