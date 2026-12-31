import type { RaceLike } from "../../game/match";
import type { Guard } from "../../game/render/camera";
import { threatsTo } from "../../game/sim/threats";
import { type Danger, DangerWatch } from "./danger";
import { DangerMark, MARK_SIZE } from "./dangerMark";
import { el, icon, setText } from "./dom";
import { cssColor } from "./format";
import { ICONS } from "./icons";
import { type Box, coarse, type ScreenView, type Spot } from "./screen";

/** Просвет между кузовом и мишенью и до края экрана, пиксели. */
const GAP = 10;
const EDGE = 6;

/** Соперник за кадром ближе этого к краю кадра не показывается: он вот-вот въедет сам, метры. */
const EDGE_NEAR = 4;
/** Сколько пикселей от краёв до стрелки: сверху место, броня и карта. */
const RIM = { side: 40, top: 96, bottom: 18 };

/** Прямоугольник вокруг машины игрока в пикселях. */
const toPixels = (b: Box, w: number, h: number): Box => ({ left: b.left * w, right: b.right * w, top: b.top * h, bottom: b.bottom * h });

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, v));

/** Шаг, с которым примеряем места вокруг машины, пиксели. */
const STEP = 6;
/** Мишень держится за прежнее место: на такую долю дальше уйти она ещё согласна. */
const KEEP = 0.35;

/**
 * Куда поставить мишень: у края машины в сторону dir. Если там край экрана или
 * кнопки, то на ближайшее к нему свободное место вокруг машины. was — где она
 * стояла только что.
 */
export function placeAlert(car: Box, dir: Spot, size: number, w: number, h: number, guard: Guard | null, was: Spot | null = null): Spot {
  const half = size / 2;
  const far = GAP + half;
  const [cx, cy] = [(car.left + car.right) / 2, (car.top + car.bottom) / 2];
  const [rx, ry] = [(car.right - car.left) / 2 + far, (car.bottom - car.top) / 2 + far];
  const out = Math.min(rx / Math.max(1e-6, Math.abs(dir.x)), ry / Math.max(1e-6, Math.abs(dir.y)));
  const ideal = { x: cx + dir.x * out, y: cy + dir.y * out };
  const clear = ({ x, y }: Spot): boolean =>
    x - half >= EDGE && x + half <= w - EDGE && y - half >= EDGE && y + half <= h - EDGE &&
    !(guard && y + half > guard.left.top * h && x - half < guard.left.edge * w) &&
    !(guard && y + half > guard.right.top * h && x + half > guard.right.edge * w);
  const away = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
  let best: Spot | null = null;
  let least = Infinity;
  const fit = (spot: Spot): void => {
    if (!clear(spot)) return;
    const cost = away(spot, ideal) + (was ? KEEP * away(spot, was) : 0);
    if (cost < least) [best, least] = [spot, cost];
  };
  fit(ideal);
  for (let x = -rx; x <= rx; x += STEP) for (const y of [-ry, ry]) fit({ x: cx + x, y: cy + y });
  for (let y = -ry; y <= ry; y += STEP) for (const x of [-rx, rx]) fit({ x: cx + x, y: cy + y });
  // Вокруг машины всё занято: остаётся ближняя точка экрана.
  return best ?? { x: clamp(ideal.x, EDGE + half, w - EDGE - half), y: clamp(ideal.y, EDGE + half, h - EDGE - half) };
}

/** Мишень у машины игрока, когда в неё летит ракета, и стрелка на ближайшего соперника за кадром. */
export class Alerts {
  private readonly mark: DangerMark;
  private readonly watch = new DangerWatch();
  private readonly beyond: { root: HTMLElement; arrow: HTMLElement; dot: HTMLElement; text: HTMLElement };
  private readonly size: number;
  /** Где мишень стояла на прошлом кадре. */
  private at: Spot | null = null;

  constructor(parent: HTMLElement) {
    const small = coarse();
    this.size = small ? MARK_SIZE.small : MARK_SIZE.big;
    this.mark = new DangerMark(parent, small);
    const root = el("div", "beyond", parent);
    this.beyond = { root, arrow: icon(ICONS.next, root), dot: el("i", "dot", root), text: el("span", "", root) };
  }

  /** guard — где на экране кнопки. Возвращает ракету, которая ударит раньше всех. */
  frame(race: RaceLike, screen: ScreenView, guard: Guard | null, frameSeconds: number): Danger | null {
    const { sim, player } = race;
    const { car } = player;
    const [w, h] = [window.innerWidth, window.innerHeight];
    const rockets = sim.arsenal.rockets;
    const threats = player.race.finish === null ? threatsTo(sim, player) : [];
    const danger = this.watch.update(threats, new Set(rockets.map((r) => r.id)), car, frameSeconds);
    const found = screen.boxOf(sim.racers.indexOf(player));
    if (!danger || !found) {
      this.at = null;
      this.mark.hide();
    } else {
      // Мишень держится у заднего бампера, а когда ракета спереди — у переднего.
      const ahead = danger.ahead ? 1 : -1;
      const bumper = this.towards(race, screen, { x: car.x + ahead * 9 * Math.sin(car.heading), y: car.y + ahead * 9 * Math.cos(car.heading) });
      this.at = placeAlert(toPixels(found, w, h), bumper, this.size, w, h, guard, this.at);
      this.mark.draw(danger, this.at, this.towards(race, screen, danger));
    }
    this.showBeyond(race, screen, guard, w, h, danger !== null);
    return danger;
  }

  hide(): void {
    this.watch.clear();
    this.at = null;
    this.mark.hide();
    this.beyond.root.classList.remove("on");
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
