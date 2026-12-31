import { closeness, type Danger } from "./danger";
import { el, setText } from "./dom";
import type { Spot } from "./screen";

/** Размер мишени, CSS px. */
export const MARK_SIZE = { small: 24, big: 30 } as const;
/** Размах пульса. */
const SWING = 0.06;
const RING = 9;
/** Риска начинается снаружи кольца и с приближением ракеты дотягивается до середины. */
const TICK = { out: 13.5, far: 9.5, near: 5.5 };
/** Сколько четверти кольца закрыто: издалека и перед ударом. */
const ARC = { far: 0.56, near: 0.94 };
const RED = "#ff3b24";
const DARK = "rgba(12,14,17,0.92)";
/** Толщина красной линии. Тёмная под ней шире на два пикселя с каждой стороны. */
const STROKE = { usual: 2.2, now: 3, rim: 4 };
/** Кольцо закрашивается с приближением: степень видно и без цвета. */
const FILL = 0.4;
/** На сколько хватает убывающей дуги, когда анимация выключена, секунды. */
const CLOCK = 2.4;

/** Анимацию в системе попросили убавить. */
export const calmMotion = (): boolean => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Красная мишень у машины: разомкнутое кольцо, четыре риски и точка. Чем меньше
 * до удара, тем кольцо полнее и плотнее закрашено: видно и без цвета.
 */
export class DangerMark {
  private readonly root: HTMLElement;
  private readonly svg: SVGElement;
  private readonly fill: SVGElement;
  private readonly layers: { rim: SVGElement; ink: SVGElement };
  private readonly rings: SVGElement[];
  private readonly ticks: SVGElement[][];
  private readonly count: HTMLElement;
  private readonly calm = calmMotion();

  constructor(parent: HTMLElement, small: boolean) {
    this.root = el("div", `danger${small ? " small" : ""}`, parent);
    const lines = (color: string) => [0, 1, 2, 3].map((i) => `<line class="t${i}" stroke="${color}" transform="rotate(${i * 90} 15 15)" x1="15" x2="15"/>`).join("");
    const ring = (color: string) => `<circle class="ring" stroke="${color}" cx="15" cy="15" r="${RING}" pathLength="4" fill="none"/>`;
    this.root.innerHTML =
      `<svg viewBox="0 0 30 30" aria-hidden="true"><g class="rim">${ring(DARK)}${lines(DARK)}<circle cx="15" cy="15" r="3.4" fill="${DARK}"/></g>` +
      `<circle class="fill" cx="15" cy="15" r="${RING}" fill="${RED}"/><g class="ink">${ring(RED)}${lines(RED)}<circle cx="15" cy="15" r="1.9" fill="${RED}"/></g></svg>`;
    this.svg = this.root.querySelector("svg")!;
    this.fill = this.root.querySelector(".fill")!;
    this.layers = { rim: this.root.querySelector(".rim")!, ink: this.root.querySelector(".ink")! };
    this.rings = [...this.root.querySelectorAll<SVGElement>(".ring")];
    this.ticks = [0, 1, 2, 3].map((i) => [...this.root.querySelectorAll<SVGElement>(`.t${i}`)]);
    this.count = el("b", "", this.root);
  }

  hide(): void {
    this.root.classList.remove("on");
  }

  /** at — середина мишени на экране, from — направление на ракету от машины. */
  draw({ eta, phase, count }: Danger, at: Spot, from: Spot): void {
    const { calm, root, svg } = this;
    const near = closeness(eta);
    const wave = calm ? 0 : Math.sin(phase * 2 * Math.PI);
    root.classList.add("on");
    const stroke = eta <= 0.6 ? STROKE.now : STROKE.usual;
    this.layers.ink.setAttribute("stroke-width", String(stroke));
    this.layers.rim.setAttribute("stroke-width", String(stroke + STROKE.rim));
    this.fill.setAttribute("fill-opacity", (FILL * near).toFixed(2));
    root.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -50%)`;
    svg.style.transform = `scale(${(1 + SWING * wave).toFixed(3)})`;
    // Контур дышит яркостью, но совсем не гаснет.
    svg.style.opacity = (0.86 + 0.14 * wave).toFixed(2);

    const arc = calm ? 4 * Math.min(1, eta / CLOCK) : ARC.far + (ARC.near - ARC.far) * near;
    for (const ring of this.rings) {
      ring.setAttribute("stroke-dasharray", calm ? `${arc.toFixed(2)} 4` : `${arc.toFixed(3)} ${(1 - arc).toFixed(3)}`);
      // Разрывы приходятся на риски, а убывающая дуга начинается сверху.
      ring.setAttribute("stroke-dashoffset", calm ? "1" : (-(1 - arc) / 2).toFixed(3));
    }
    const inner = TICK.far + (TICK.near - TICK.far) * near;
    // Риски стоят сверху, справа, снизу и слева: ярче та, что смотрит на ракету.
    const side = Math.abs(from.x) > Math.abs(from.y) ? (from.x > 0 ? 1 : 3) : from.y > 0 ? 2 : 0;
    this.ticks.forEach(([rim, ink], i) => {
      for (const l of [rim, ink]) {
        l.setAttribute("y1", String(15 - TICK.out));
        l.setAttribute("y2", (15 - inner).toFixed(1));
      }
      ink.setAttribute("stroke", i === side ? "#fff" : RED);
    });
    setText(this.count, count > 1 ? String(count) : "");
    this.count.classList.toggle("on", count > 1);
  }
}
