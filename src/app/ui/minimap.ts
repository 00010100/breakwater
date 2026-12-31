import type { Track } from "../../game/sim/track";
import type { Path, Vec2 } from "../../game/sim/spline";

const NS = "http://www.w3.org/2000/svg";
const PAD = 14;

const shape = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent: SVGElement): SVGElementTagNameMap[K] => {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  parent.appendChild(node);
  return node;
};

/** Линия пути для svg. На карте y вверх, в svg вниз. */
export function pathData(path: Path, closed: boolean): string {
  const pts: Vec2[] = [];
  for (let i = 0; i < path.samples.length; i += 4) pts.push(path.samples[i]);
  if (!closed) pts.push(path.samples[path.samples.length - 1]);
  const text = pts.map((p) => `${p.x.toFixed(1)} ${(-p.y).toFixed(1)}`).join("L");
  return `M${text}${closed ? "Z" : ""}`;
}

/** Схема трассы из тех же данных, по которым едут машины. */
export class MiniMap {
  private readonly dots: { node: SVGCircleElement; at: string }[] = [];
  private readonly svg: SVGSVGElement;

  constructor(parent: HTMLElement, track?: Track) {
    this.svg = document.createElementNS(NS, "svg");
    this.svg.setAttribute("class", "map");
    this.svg.setAttribute("aria-hidden", "true");
    parent.appendChild(this.svg);
    if (track) this.setTrack(track);
  }

  /** Нарисовать другую трассу. Точки машин появятся с первым setCars. */
  setTrack(track: Track): void {
    this.svg.replaceChildren();
    this.dots.length = 0;
    const all = [track.main, ...track.branches.map((b) => b.path)].flatMap((p) => p.samples);
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => -p.y);
    const x = Math.min(...xs) - PAD;
    const y = Math.min(...ys) - PAD;
    const w = Math.max(...xs) + PAD - x;
    const h = Math.max(...ys) + PAD - y;
    this.svg.setAttribute("viewBox", `${x.toFixed(0)} ${y.toFixed(0)} ${w.toFixed(0)} ${h.toFixed(0)}`);

    const main = pathData(track.main, true);
    const lines = [...track.branches.map((b) => pathData(b.path, false)), main];
    const line = { fill: "none", "stroke-linejoin": "round", "stroke-linecap": "round" };
    for (const d of lines) shape("path", { ...line, d, stroke: "#16181c", "stroke-width": 19 }, this.svg);
    for (const d of lines) shape("path", { ...line, d, stroke: "#f4f1ea", "stroke-width": 10.5 }, this.svg);
    // Финиш: клетчатая черта поперёк дороги.
    const a = track.main.offsetPoint(0, -15);
    const b = track.main.offsetPoint(0, 15);
    const finish = { x1: a.x, y1: -a.y, x2: b.x, y2: -b.y };
    shape("line", { ...finish, stroke: "#16181c", "stroke-width": 11 }, this.svg);
    shape("line", { ...finish, stroke: "#f4f1ea", "stroke-width": 5, "stroke-dasharray": "5 5" }, this.svg);
  }

  /** Точки машин. Последняя рисуется поверх остальных. */
  setCars(cars: readonly { x: number; y: number; color: string; me: boolean }[]): void {
    while (this.dots.length < cars.length) {
      this.dots.push({ node: shape("circle", { r: 8, stroke: "#16181c", "stroke-width": 4 }, this.svg), at: "" });
    }
    this.dots.slice(cars.length).forEach(({ node }) => (node.style.display = "none"));
    const order = [...cars].sort((a, b) => Number(a.me) - Number(b.me));
    order.forEach((car, i) => {
      const dot = this.dots[i];
      dot.node.style.display = "";
      const at = `${car.x.toFixed(0)} ${(-car.y).toFixed(0)} ${car.color} ${car.me}`;
      if (dot.at === at) return;
      dot.at = at;
      dot.node.setAttribute("cx", car.x.toFixed(0));
      dot.node.setAttribute("cy", (-car.y).toFixed(0));
      dot.node.setAttribute("fill", car.color);
      dot.node.setAttribute("r", car.me ? "12" : "8.5");
    });
  }
}
