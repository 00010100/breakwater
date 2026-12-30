import type * as THREE from "three";
import { ITEM_IDS, type ItemId } from "../content/items";
import { hexRgb, mixRgb, Picture, type RGB, segment, smoothstep } from "./textures";

// Жетоны предметов: шестиугольник своего цвета и значок. Цвет и форма значка
// у каждого свои, чтобы предмет узнавался и без различения цветов.

export const ITEM_TINT: Record<ItemId, number> = { nitro: 0x6fe04a, shield: 0x46b4ff, impulse: 0xff9a2e, repair: 0x3fe0b4, interceptor: 0xff5b48, emp: 0xb48cff };

/** Клеток в ряду атласа. */
const COLUMNS = 4;
const CELL = 128;

/** Значки: глубина внутрь фигуры, координаты от -1 до 1, y вверх. */
const MARKS: Record<ItemId, (x: number, y: number) => number> = {
  // Два шеврона вперёд и пламя.
  nitro: (x, y) => {
    const chevron = (top: number) => Math.min(0.15 - Math.abs(y - top + 0.75 * Math.abs(x)) * 0.8, 0.62 - Math.abs(x));
    const flame = 0.17 - Math.hypot(x, (y + 0.66) * 0.62);
    return Math.max(chevron(0.78), chevron(0.3), flame);
  },
  // Контур щита, половина закрашена.
  shield: (x, y) => {
    const body = (k: number) => Math.min(k * 0.66 * Math.sqrt(Math.max(0, Math.min(1, (y + 0.86 * k) / (0.95 * k)))) - Math.abs(x), k * 0.74 - y - 0.12 * Math.abs(x));
    return Math.max(Math.min(body(1), -body(0.76)), Math.min(body(0.62), x));
  },
  // Молния в разорванном круге.
  emp: (x, y) => {
    const upper = Math.min(0.16 - Math.abs(x + 0.04 - (y - 0.28) * 0.5), y + 0.06, 0.62 - y);
    const lower = Math.min(0.16 - Math.abs(x - 0.04 - (y + 0.28) * 0.5), 0.06 - y, y + 0.62);
    const bar = Math.min(0.09 - Math.abs(y), 0.3 - Math.abs(x));
    const ring = Math.min(0.09 - Math.abs(Math.hypot(x, y) - 0.84), Math.abs(y) - 0.22);
    return Math.max(upper, lower, bar, ring);
  },
  // Ракета в уголках прицела.
  interceptor: (x, y) => {
    const body = Math.min(0.2 - Math.abs(x), 0.52 - y - Math.abs(x) * 1.6, y + 0.42);
    const fins = Math.min(0.42 - Math.abs(x), y + 0.52, -0.12 - y - (Math.abs(x) - 0.2) * 0.8);
    const [ax, ay] = [Math.abs(x), Math.abs(y)];
    const corner = Math.max(Math.min(0.09 - Math.abs(ax - 0.82), ay - 0.48, 0.91 - ay), Math.min(0.09 - Math.abs(ay - 0.82), ax - 0.48, 0.91 - ax));
    return Math.max(body, fins, corner);
  },
  // Гаечный ключ наискосок.
  repair: (x, y) => {
    const handle = 0.17 - segment(x, y, -0.5, -0.5, 0.36, 0.36);
    const head = (cx: number, cy: number, dx: number, dy: number) =>
      Math.min(0.36 - Math.hypot(x - cx, y - cy), Math.max(Math.abs((x - cx) * dy - (y - cy) * dx) - 0.13, -((x - cx) * dx + (y - cy) * dy) - 0.02));
    return Math.max(handle, head(0.5, 0.5, 0.707, 0.707), head(-0.54, -0.54, -0.707, -0.707));
  },
  // Волны во все стороны от точки.
  impulse: (x, y) => {
    const r = Math.hypot(x, y);
    const wave = (at: number) => Math.min(0.1 - Math.abs(r - at), Math.abs(Math.abs(x) - Math.abs(y)) / 1.414 - 0.1);
    return Math.max(0.2 - r, wave(0.5), wave(0.84));
  },
};

/** Расстояние внутрь шестиугольника с плоским верхом, от 0 на краю. */
const hexagon = (x: number, y: number, size: number): number => size - Math.max(Math.abs(x) * 0.866 + Math.abs(y) * 0.5, Math.abs(y));

/** Картинка всех жетонов и где в ней каждый: u0, v0, ширина, высота. */
export function itemAtlas(): { texture: THREE.DataTexture; cell: (id: ItemId) => readonly [number, number, number, number] } {
  const rows = Math.ceil(ITEM_IDS.length / COLUMNS);
  const pic = new Picture(COLUMNS * CELL, rows * CELL);
  pic.data.fill(0);
  const cells = new Map<ItemId, readonly [number, number, number, number]>();
  const soft = 2.4 / CELL;
  ITEM_IDS.forEach((id, i) => {
    const [cx, cy] = [(i % COLUMNS) * CELL, Math.floor(i / COLUMNS) * CELL];
    const tint = hexRgb(ITEM_TINT[id]);
    const pale: RGB = mixRgb(tint, [1, 1, 1], 0.82);
    const deep: RGB = mixRgb(tint, [0.02, 0.03, 0.05], 0.78);
    pic.paint(cx, cy, CELL, CELL, (u, v) => {
      const x = (u * 2 - 1) * 1.12;
      const y = (v * 2 - 1) * 1.12;
      const d = hexagon(x, y, 0.86);
      const glow = 0.5 * smoothstep(-0.24, 0, d);
      const inside = smoothstep(-soft, soft, d);
      const rim = inside * (1 - smoothstep(0.1 - soft, 0.1 + soft, d));
      const mark = smoothstep(-soft, soft, MARKS[id](x / 0.56, y / 0.56) * 0.56);
      const c = mixRgb(mixRgb(deep, tint, rim), pale, mark);
      return [...mixRgb(tint, c, inside), Math.max(glow * (1 - inside), inside * (0.8 + 0.2 * Math.max(rim, mark)))] as const;
    });
    cells.set(id, [cx / pic.width, cy / pic.height, CELL / pic.width, CELL / pic.height]);
  });
  return { texture: pic.texture({ anisotropy: 2 }), cell: (id) => cells.get(id)! };
}
