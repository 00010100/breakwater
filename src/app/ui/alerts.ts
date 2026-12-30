import type { RaceLike } from "../../game/match";
import type { Guard } from "../../game/render/camera";
import { type Threat, threatsTo } from "../../game/sim/threats";
import { el, icon, setText } from "./dom";
import { cssColor } from "./format";
import { ICONS } from "./icons";
import { type Box, coarse, type ScreenView, type Spot } from "./screen";

/** Размер предупреждения, пиксели: на телефоне и на компьютере. */
const SIZE = { small: [22, 14], big: [28, 18] } as const;
/** Просвет до машины и до края экрана, пиксели. */
const GAP = 8;
const EDGE = 6;
/** До попадания меньше стольких секунд: сигнал бледный, мигает, горит. */
const NEAR = 1.2;
const SOON = 0.8;
const NOW = 0.35;
/** Угрозы ближе этого угла друг к другу — одно направление. */
const SAME = Math.PI / 4;
const MARKS = 3;
/** Толщина шевронов: когда только целятся, издалека, скоро и вот-вот. */
const STROKE = { aim: 1.6, far: 1.8, near: 2.4, soon: 3.4, now: 3.4 } as const;
type Stage = keyof typeof STROKE;

/** Что показать про угрозу. */
export const stageOf = ({ eta, flying }: Pick<Threat, "eta" | "flying">): Stage =>
  !flying || eta === null ? "aim" : eta <= NOW ? "now" : eta <= SOON ? "soon" : eta <= NEAR ? "near" : "far";

/** Соперник за кадром ближе этого к краю кадра не показывается: он вот-вот въедет сам, метры. */
const EDGE_NEAR = 4;
/** Сколько пикселей от краёв до стрелки: сверху место, броня и карта. */
const RIM = { side: 40, top: 96, bottom: 18 };

/** Прямоугольник вокруг машины игрока в пикселях. */
const toPixels = (b: Box, w: number, h: number): Box => ({ left: b.left * w, right: b.right * w, top: b.top * h, bottom: b.bottom * h });

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, v));

/**
 * Куда поставить предупреждение: у края машины со стороны угрозы, но не на
 * кузове, не за экраном и не под кнопками.
 */
export function placeAlert(car: Box, dir: Spot, [mw, mh]: readonly [number, number], w: number, h: number, guard: Guard | null): Spot {
  const [cx, cy] = [(car.left + car.right) / 2, (car.top + car.bottom) / 2];
  const out = Math.min((car.right - car.left) / 2 / Math.max(1e-6, Math.abs(dir.x)), (car.bottom - car.top) / 2 / Math.max(1e-6, Math.abs(dir.y)));
  const far = out + GAP + mh / 2;
  let x = clamp(cx + dir.x * far, EDGE + mw / 2, w - EDGE - mw / 2);
  let y = clamp(cy + dir.y * far, EDGE + mh / 2, h - EDGE - mh / 2);
  const reach = Math.max(mw, mh) / 2;
  const onCar = x > car.left - reach && x < car.right + reach && y > car.top - mh / 2 && y < car.bottom + mh / 2;
  if (onCar) {
    // Снизу места нет: встаём сбоку, со стороны угрозы. Если там кнопки, а с другой стороны чисто — с другой.
    const left = car.left - GAP - mw / 2;
    const right = car.right + GAP + mw / 2;
    const clear = (at: number) => at - mw / 2 >= EDGE && at + mw / 2 <= w - EDGE && !(guard && y + mh / 2 > guard.left.top * h && at - mw / 2 < guard.left.edge * w) && !(guard && y + mh / 2 > guard.right.top * h && at + mw / 2 > guard.right.edge * w);
    const sides = (dir.x || w / 2 - cx) < 0 ? [left, right] : [right, left];
    x = clamp(sides.find(clear) ?? sides[0], EDGE + mw / 2, w - EDGE - mw / 2);
  }
  for (const side of ["left", "right"] as const) {
    if (!guard) break;
    const { edge, top } = guard[side];
    const under = side === "left" ? x - mw / 2 < edge * w : x + mw / 2 > edge * w;
    if (under && y + mh / 2 > top * h) y = top * h - EDGE - mh / 2;
  }
  return { x, y };
}

/** Шевроны у машины игрока и стрелка на ближайшего соперника за кадром. */
export class Alerts {
  private readonly marks: { root: HTMLElement; paths: SVGPathElement[]; stage: string }[];
  private readonly beyond: { root: HTMLElement; arrow: HTMLElement; dot: HTMLElement; text: HTMLElement };
  private readonly small = coarse();

  constructor(parent: HTMLElement) {
    this.marks = Array.from({ length: MARKS }, () => {
      const root = el("div", `alert${this.small ? " small" : ""}`, parent);
      root.innerHTML = `<svg viewBox="0 0 28 18" aria-hidden="true"><path fill="none" stroke="#ff3b24" stroke-width="2" d="M3 9L14 2L25 9"/><path fill="none" stroke="#ff3b24" stroke-width="2" d="M3 16L14 9L25 16"/></svg>`;
      return { root, paths: [...root.querySelectorAll("path")], stage: "" };
    });
    const root = el("div", "beyond", parent);
    this.beyond = { root, arrow: icon(ICONS.next, root), dot: el("i", "dot", root), text: el("span", "", root) };
  }

  /** guard — где на экране кнопки. */
  frame(race: RaceLike, screen: ScreenView, guard: Guard | null): void {
    const { sim, player } = race;
    const [w, h] = [window.innerWidth, window.innerHeight];
    const found = screen.boxOf(sim.racers.indexOf(player));
    const threats = found && player.race.finish === null ? threatsTo(sim, player) : [];
    const groups: { dir: Spot; threat: Threat }[] = [];
    // Ближайшая по времени первая: она и задаёт вид своего направления.
    for (const threat of threats) {
      const dir = this.towards(race, screen, threat);
      if (!groups.some((g) => Math.abs(Math.atan2(g.dir.x * dir.y - g.dir.y * dir.x, g.dir.x * dir.x + g.dir.y * dir.y)) < SAME)) groups.push({ dir, threat });
    }
    this.marks.forEach((mark, i) => {
      const group = groups[i];
      mark.root.classList.toggle("on", group !== undefined);
      if (!group || !found) return;
      const stage = stageOf(group.threat);
      if (stage !== mark.stage) {
        mark.stage = stage;
        mark.root.dataset.stage = stage;
        // Пока только целятся, шеврон один.
        mark.paths.forEach((p, k) => {
          p.setAttribute("stroke-width", String(stage === "aim" && k === 1 ? 0 : STROKE[stage]));
          p.setAttribute("stroke", stage === "now" ? "#ff1500" : "#ff4a30");
        });
      }
      const { x, y } = placeAlert(toPixels(found, w, h), group.dir, this.small ? SIZE.small : SIZE.big, w, h, guard);
      // Остриё смотрит на машину: туда летит ракета.
      const turn = Math.atan2(-group.dir.x, group.dir.y);
      mark.root.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%) rotate(${turn.toFixed(2)}rad)`;
    });
    this.showBeyond(race, screen, guard, w, h, threats.some((t) => t.flying));
  }

  hide(): void {
    for (const { root } of [...this.marks, this.beyond]) root.classList.remove("on");
  }

  /** Направление на экране от машины игрока к точке сцены. */
  private towards({ player: { car } }: RaceLike, screen: ScreenView, at: Spot): Spot {
    const far = Math.hypot(at.x - car.x, at.y - car.y) || 1;
    const [ux, uy] = [(at.x - car.x) / far, (at.y - car.y) / far];
    const a = screen.spot(car.x, car.y, 0.5);
    // Камера стоит в десяти метрах позади: дальше трёх метров точка может оказаться за ней.
    const b = screen.spot(car.x + ux * 3, car.y + uy * 3, 0.5);
    if (!a || !b) return { x: 0, y: 1 };
    const [x, y] = [(b.x - a.x) * window.innerWidth, (b.y - a.y) * window.innerHeight];
    const size = Math.hypot(x, y);
    return size < 1e-3 ? { x: 0, y: 1 } : { x: x / size, y: y / size };
  }

  /** Ближайший по трассе соперник за кадром: где он и сколько до него метров дороги. */
  private showBeyond(race: RaceLike, screen: ScreenView, guard: Guard | null, w: number, h: number, danger: boolean): void {
    const { sim, player, teams } = race;
    const lap = sim.track.main.length;
    let nearest: { i: number; along: number } | null = null;
    sim.racers.forEach((r, i) => {
      if (r === player || r.race.finish !== null) return;
      // Круг и развилка: расстояние по дороге, а не по разнице кругов.
      const ahead = (((r.distance - player.distance) % lap) + lap) % lap;
      const along = ahead > lap / 2 ? ahead - lap : ahead;
      if (!nearest || Math.abs(along) < Math.abs(nearest.along)) nearest = { i, along };
    });
    const { root, arrow, dot, text } = this.beyond;
    const found = nearest as { i: number; along: number } | null;
    const on = found !== null && !danger && player.race.finish === null && sim.countdown === 0 && Math.abs(found.along) > EDGE_NEAR && screen.boxOf(found.i) === null;
    root.classList.toggle("on", on);
    if (!on || !found) return;
    const rival = sim.racers[found.i];
    const dir = this.towards(race, screen, rival.car);
    const mid: Spot = { x: w / 2, y: (RIM.top + h - RIM.bottom) / 2 };
    const k = Math.min((w / 2 - RIM.side) / Math.max(1e-6, Math.abs(dir.x)), ((h - RIM.bottom - RIM.top) / 2) / Math.max(1e-6, Math.abs(dir.y)));
    const x = mid.x + dir.x * k;
    let y = mid.y + dir.y * k;
    for (const side of ["left", "right"] as const) {
      if (!guard) break;
      const { edge, top } = guard[side];
      if ((side === "left" ? x - 50 < edge * w : x + 50 > edge * w) && y > top * h - 24) y = top * h - 24;
    }
    root.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
    arrow.style.transform = `rotate(${Math.atan2(dir.y, dir.x).toFixed(2)}rad)`;
    dot.style.background = cssColor(teams[found.i].color);
    // Рядом на дороге, но на другом круге.
    const laps = Math.round((rival.distance - player.distance - found.along) / lap);
    setText(text, `${Math.round(Math.abs(found.along))} м${laps === 0 ? "" : ` · ${laps > 0 ? "+" : "−"}${Math.abs(laps)} коло`}`);
  }
}
