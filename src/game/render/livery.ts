import type * as THREE from "three";
import type { CarId } from "../content/cars";
import type { LiveryId } from "../content/paints";
import { shapeOf } from "./carShapes";
import type { Projection, Region, V3 } from "./shapes";
import { clamp01, fbm, hexRgb, mix, mixRgb, noise, Picture, type RGB, smoothstep, stencil, stripes } from "./textures";

// Раскраска машин: полосы, стыки панелей, потёртости и грязь. В заводской
// ливрее краска в картинке белая, цвет команды умножается на неё из вершин.
// В ливреях за кубки цветов несколько, поэтому они сразу в картинке.

/** Какая часть машины попадает в картинку, метры. Длинная машина задаёт свою длину сама. */
const X = 1.05;
const REACH = 2.2;
const Y0 = 0.2;
const Y1 = 1.8;

export interface Livery {
  texture: THREE.DataTexture;
  plain: Region;
  glass: Region;
  tread: Region;
  hazard: Region;
  drop: Region;
  /** Развёртка крашеных панелей: сверху, сбоку, спереди и сзади. */
  paint: Projection;
}

const BLACK: RGB = [0.055, 0.055, 0.065];
const MUD: RGB = hexRgb(0x6a5540);

/** Линия шириной w вокруг значения at. */
const line = (x: number, at: number, w: number) => 1 - smoothstep(w * 0.5, w, Math.abs(x - at));

/** Что нарисовать на кузове. */
export interface LiveryStyle {
  car: CarId;
  design: LiveryId;
  /** Цвет кузова: заводской ливрее он не нужен. */
  color: number;
}
const FACTORY: LiveryStyle = { car: "shershen", design: "factory", color: 0xffffff };

const WHITE: RGB = [0.93, 0.91, 0.86];
const SEA: RGB = hexRgb(0x12828c);

/** «Горизонт»: ночные горы, над ними полоса рассвета. */
const NIGHT: RGB = hexRgb(0x16233f);
const DAWN: RGB = hexRgb(0xf08a3c);
const SUN: RGB = hexRgb(0xffcf6a);
/** Гребень гор на борту: высота от пояса кузова вниз в метре z. */
const ridge = (z: number): number => -0.24 + 0.13 * Math.abs(((z * 0.9 + 9.3) % 1) - 0.5) * 2 + 0.09 * Math.abs(((z * 2.3 + 9.1) % 1) - 0.5) * 2;

/** Цвет вершин кузова: в ливреях за кубки краска уже в картинке. */
export const vertexPaint = ({ design, color }: LiveryStyle): number => (design === "factory" ? color : 0xffffff);

/** Якорь команды в квадрате от -1 до 1. */
function anchor(x: number, y: number): number {
  const ax = Math.abs(x);
  const ink = Math.min(
    Math.abs(Math.hypot(x, y - 0.78) - 0.16) - 0.07,
    Math.max(ax - 0.09, Math.abs(y + 0.12) - 0.78),
    Math.max(ax - 0.4, Math.abs(y - 0.38) - 0.08),
    Math.max(Math.abs(Math.hypot(x, y + 0.18) - 0.68) - 0.1, y + 0.3),
    // Лапы на концах дуги.
    ax + Math.abs(y + 0.26) - 0.9 > 0 ? 1 : Math.max(0.46 - ax, Math.abs(y + 0.26) - 0.22),
  );
  return 1 - smoothstep(-0.03, 0.03, ink);
}

/** calm — для гонки: издалека мелкие полосы сливаются, остаются только крупные. */
export function buildLivery(size = 1024, calm = false, { car, design, color }: LiveryStyle = FACTORY): Livery {
  const { seams, reach: Z = REACH } = shapeOf(car);
  const team = design === "port";
  const dawn = design === "horizon";
  const base: RGB = design === "factory" ? [1, 1, 1] : hexRgb(color);
  const pic = new Picture(size);
  const k = size / 1024;
  const cell = (x: number, y: number, w: number, h: number, draw: (u: number, v: number) => RGB) =>
    pic.paint(x * k, y * k, w * k, h * k, draw, Math.max(1, Math.round(4 * k)));

  const worn = (c: RGB, u: number, v: number, seed: number, amount: number): RGB => {
    const shade = mix(0.9, 1.03, fbm(u * 10, v * 10, 4, 64, seed));
    const chips = smoothstep(0.765, 0.785, fbm(u * 30, v * 30, 3, 64, seed + 3)) * amount;
    const base = c.map((q) => q * shade) as unknown as RGB;
    return mixRgb(base, [0.56, 0.53, 0.5], chips * 0.4);
  };

  const top = cell(6, 6, 480, 1006, (u, v) => {
    const x = (u * 2 - 1) * X;
    const z = (0.5 - v) * 2 * Z;
    const ax = Math.abs(x);
    let c: RGB = base;
    if (team) {
      // Белый клин от носа к крыше с бирюзовой каймой, на крыше номер.
      const half = z < seams.hood ? 0.16 + (z + 2.2) * 0.2 : 0.46;
      c = mixRgb(c, SEA, 1 - smoothstep(half + 0.1, half + 0.115, ax));
      c = mixRgb(c, WHITE, 1 - smoothstep(half, half + 0.012, ax));
      if (z > 0.1 && z < 1.4) c = mixRgb(c, BLACK, stencil("07", x * 3.4 + 1.3, 2.6 - (z - 0.2) * 2.4, 0.22, 0.05));
      if (z < seams.hood) c = mixRgb(c, BLACK, line(ax, 0.7, 0.018) * 0.8);
      return worn(c, u, v * 2, 5, 0.9);
    }
    if (dawn) {
      // На крыше солнце в полосах, к носу сходится клин рассвета.
      const wedge = 0.1 + Math.max(0, seams.hood - z) * 0.17;
      if (z < seams.hood) {
        c = mixRgb(c, DAWN, 1 - smoothstep(wedge + 0.1, wedge + 0.115, ax));
        c = mixRgb(c, NIGHT, 1 - smoothstep(wedge, wedge + 0.012, ax));
        c = mixRgb(c, BLACK, line(ax, 0.7, 0.018) * 0.8);
      } else {
        const r = Math.hypot(x, z - 0.72);
        const cuts = z > 0.72 ? smoothstep(0.46, 0.5, ((z - 0.72) * 7) % 1) : 1;
        c = mixRgb(c, NIGHT, 1 - smoothstep(0.62, 0.635, ax));
        c = mixRgb(c, mixRgb(SUN, DAWN, clamp01((z - 0.4) / 0.8)), (1 - smoothstep(0.42, 0.435, r)) * cuts);
      }
      return worn(c, u, v * 2, 5, 0.9);
    }
    // Капот: чёрные «ёлочкой» в середине.
    if (z < seams.hood) {
      const s = calm
        ? smoothstep(0.1, 0.12, ax) * (1 - smoothstep(0.3, 0.32, ax))
        : stripes((z + ax * 0.55) * 2.1 + 0.1, 0.04) * (1 - smoothstep(0.46, 0.48, ax));
      c = mixRgb(c, BLACK, s);
      const seam = Math.max(line(ax, 0.7, 0.018), line(z, seams.hood - 0.06, 0.03));
      c = mixRgb(c, BLACK, seam * 0.8);
    } else {
      // Крыша: две продольные полосы и косые по переднему краю.
      const band = smoothstep(0.17, 0.18, ax) * (1 - smoothstep(0.4, 0.41, ax));
      const front = z < 0.28 && !calm ? stripes((x + z * 0.5) * 3.2, 0.05) : band;
      c = mixRgb(c, BLACK, front);
    }
    return worn(c, u, v * 2, 5, 0.9);
  });
  const side = cell(496, 6, 520, 190, (u, v) => {
    const z = (u * 2 - 1) * Z;
    const y = Y0 + v * (Y1 - Y0);
    let c: RGB = base;
    // Косые полосы на двери ближе к корме.
    const slant = z - (y - 0.4) * 0.5;
    if (team) {
      // Широкая белая полоса через дверь, по краям бирюза, на ней якорь: он одинаковый с обоих бортов.
      const band = (from: number, to: number) => smoothstep(from - 0.01, from + 0.01, slant) * (1 - smoothstep(to - 0.01, to + 0.01, slant));
      c = mixRgb(c, SEA, Math.max(band(-0.56, 0.42), band(0.54, 0.66)));
      c = mixRgb(c, WHITE, band(-0.46, 0.32));
      c = mixRgb(c, BLACK, anchor((z + 0.03) / 0.19, (y - seams.belt + 0.32) / 0.19));
    } else if (dawn) {
      const top = seams.belt + ridge(z);
      const glow = clamp01((top + 0.15 - y) / 0.15);
      c = mixRgb(c, mixRgb(SUN, DAWN, glow), smoothstep(top + 0.16, top + 0.15, y));
      c = mixRgb(c, NIGHT, smoothstep(top + 0.012, top, y));
    } else {
      const patch = smoothstep(-0.12, -0.1, slant) * (1 - smoothstep(0.86, 0.88, slant));
      const s = stripes((z - y * 0.75) * 3.1, 0.05) * patch * (1 - smoothstep(seams.belt - 0.14, seams.belt - 0.12, y));
      c = mixRgb(c, BLACK, s);
    }
    const [door, back, panel] = seams.doors;
    const seam = Math.max(
      line(z, door, 0.02),
      line(z, back, 0.02),
      panel !== undefined && y > 0.5 ? line(z, panel, 0.018) : 0,
      line(y, seams.belt - 0.59, 0.02),
      line(y, seams.belt, 0.018),
    );
    c = mixRgb(c, BLACK, seam * 0.85);
    // Ручка двери.
    if (Math.abs(z - back + 0.18) < 0.1 && Math.abs(y - seams.belt + 0.13) < 0.022) c = BLACK;
    c = worn(c, u * 2, v, 11, 1);
    const mud = smoothstep(0.75, 0.3, y + (fbm(u * 24, v * 6, 4, 64, 15) - 0.5) * 0.5);
    return mixRgb(c, MUD, mud * 0.6);
  });
  const end = (rear: boolean) => (u: number, v: number): RGB => {
    const x = (u * 2 - 1) * X;
    const y = Y0 + v * (Y1 - Y0);
    let c: RGB = base;
    if (team && !rear) c = mixRgb(c, WHITE, 1 - smoothstep(0.2, 0.212, Math.abs(x)));
    if (dawn) c = mixRgb(c, NIGHT, smoothstep(seams.belt - 0.3, seams.belt - 0.31, y));
    if (rear) {
      const seam = Math.max(line(y, 0.72, 0.02), line(Math.abs(x), 0.62, 0.018));
      c = mixRgb(c, BLACK, seam * 0.8);
    }
    c = worn(c, u, v, rear ? 21 : 25, 1);
    return mixRgb(c, MUD, smoothstep(0.7, 0.3, y) * 0.5);
  };
  const front = cell(496, 208, 252, 190, end(false));
  const back = cell(760, 208, 252, 190, end(true));

  const plain = cell(496, 410, 252, 252, (u, v) => {
    const c = mix(0.82, 1.06, fbm(u * 6, v * 6, 5, 64, 31));
    const scratch = smoothstep(0.8, 0.92, noise(u * 50, v * 6, 64, 33)) * 0.14;
    const chip = smoothstep(0.7, 0.74, fbm(u * 22, v * 22, 3, 64, 36)) * 0.25;
    return [c - scratch + chip, c - scratch + chip, c - scratch + chip];
  });
  const glass = cell(760, 410, 124, 124, (u, v) => {
    const sky = mixRgb([0.05, 0.075, 0.1], [0.2, 0.32, 0.4], smoothstep(0.1, 1, v) ** 1.6);
    const glint = smoothstep(0.02, 0, Math.abs(((u + v * 0.6) % 0.9) - 0.42) - 0.08);
    const thin = smoothstep(0.02, 0, Math.abs(((u + v * 0.6) % 0.9) - 0.6) - 0.02);
    return mixRgb(sky, [0.6, 0.74, 0.8], clamp01(glint * 0.35 + thin * 0.25) * smoothstep(0, 0.5, v));
  });
  const tread = cell(896, 410, 120, 124, (u, v) => {
    // Одна клетка — один сегмент шины: два зацепа со сдвигом.
    const left = u < 0.5;
    const t = (v * 2 + (left ? 0 : 0.5)) % 1;
    const lug = t < 0.62 && Math.abs(u - (left ? 0.24 : 0.76)) < 0.21;
    const c = lug ? 0.24 : 0.075;
    return [c, c, c * 1.03];
  });
  const hazard = cell(760, 546, 256, 56, (u, v) => {
    const s = stripes(u * 5 - v * 1.1, 0.05);
    return worn(mixRgb([0.09, 0.09, 0.1], [0.98, 0.73, 0.1], s), u * 3, v, 41, 1);
  });
  const drop = cell(760, 614, 120, 120, (u, v) => {
    // Капля на баке: круг снизу, остриё сверху.
    const x = (u - 0.5) * 2;
    const y = (v - 0.42) * 2;
    const r = 0.42;
    const cone = y > 0 ? r * (1 - y / 1.02) : Math.sqrt(Math.max(0, r * r - y * y));
    const ink = 1 - smoothstep(cone - 0.03, cone + 0.03, Math.abs(x));
    const inside = y > -r && y < 1.02 ? ink : 0;
    return worn(mixRgb([1, 1, 1], BLACK, inside), u, v, 45, 0.8);
  });

  const at = (r: Region, u: number, v: number) => [r.u0 + (r.u1 - r.u0) * clamp01(u), r.v0 + (r.v1 - r.v0) * clamp01(v)];
  const paint: Projection = (points, n) => {
    const [nx, ny, nz] = n.map(Math.abs);
    return points.flatMap((p: V3) => {
      if (ny > 0.55) return at(top, p[0] / X / 2 + 0.5, 0.5 - p[2] / Z / 2);
      const v = (p[1] - Y0) / (Y1 - Y0);
      if (nx > nz) return at(side, p[2] / Z / 2 + 0.5, v);
      return at(n[2] < 0 ? front : back, p[0] / X / 2 + 0.5, v);
    });
  };
  return { texture: pic.texture({ anisotropy: 8 }), plain, glass, tread, hazard, drop, paint };
}
