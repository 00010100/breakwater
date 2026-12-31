import type { Racer } from "../../game/sim/racer";
import { el } from "./dom";

/** Сколько полос с каждой стороны кадра. */
const PER_SIDE = 6;

/**
 * Короткие потоки у левого и правого края, пока машину разгоняет нитро,
 * «Шаленство» или выход из заноса. Середина кадра и кнопки остаются чистыми.
 */
export class Streaks {
  private readonly root: HTMLElement;
  /** Игрок их не выключил, и графика не упрощена. */
  allowed = true;

  constructor(parent: HTMLElement) {
    this.root = el("div", "streaks", parent);
    this.root.setAttribute("aria-hidden", "true");
    for (const side of ["left", "right"]) {
      const half = el("div", side, this.root);
      for (let i = 0; i < PER_SIDE; i++) {
        const line = el("i", "", half);
        // Полосы идут от середины кадра к краю и не сходятся в один ритм.
        line.style.setProperty("--y", `${8 + (i * 84) / (PER_SIDE - 1)}%`);
        line.style.setProperty("--tilt", `${(i / (PER_SIDE - 1) - 0.5) * 44}deg`);
        line.style.setProperty("--wait", `${-((i * 0.37) % 1) * 0.6}s`);
      }
    }
  }

  /** still — кадр стоит: пауза или отсчёт. */
  frame({ fighter: { nitro, frenzy }, drift, race }: Racer, still: boolean): void {
    const rushing = this.allowed && !still && race.finish === null && (nitro > 0 || frenzy > 0 || drift.running > 0);
    this.root.classList.toggle("on", rushing);
    if (rushing) this.root.dataset.kind = frenzy > 0 ? "frenzy" : nitro > 0 ? "nitro" : "drift";
  }

  hide(): void {
    this.root.classList.remove("on");
  }
}
