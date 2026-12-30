import type { PropDef } from "./types";

// Порт вокруг «Термінала 07». Координаты карты, метры. Тест проверяет, что
// ничего не стоит на дороге.

const RED = 0xb8472c;
const BLUE = 0x3a6f94;
const TEAL = 0x3f8f8c;
const GREY = 0xa9b0b2;
const NAVY = 0x27496b;
const SAND = 0xd9a92f;

// У каждого участка свой цвет контейнеров, краны пронумерованы по ходу гонки.
const HUE = { quay: RED, hairpin: SAND, bends: BLUE, fork: TEAL, water: 0xd6d3ca };

export const TERMINAL_07_PORT: readonly PropDef[] = [
  // Причал у старта: контейнеровоз, причальные краны и свет.
  { kind: "ship", x: 48, y: -29, angle: 0, length: 104, beam: 19, color: NAVY, seed: 5 },
  { kind: "quay-crane", x: 34, y: -13.4, angle: 0, reach: 24, number: 1 },
  { kind: "quay-crane", x: 82, y: -13.4, angle: 0, reach: 24, number: 2 },

  // Внутри круга у старта: склад 03, стоянка и площадки.
  { kind: "warehouse", x: 22, y: 29, angle: 0, length: 40, width: 16, height: 7, color: 0x8b8378, number: 0 },
  { kind: "truck", x: 14, y: 15.6, angle: 0, cab: RED, load: GREY },
  { kind: "forklift", x: 32, y: 15.4, angle: 0.5 },
  { kind: "stuff", x: 41, y: 16, angle: 0, seed: 3 },
  { kind: "yard", x: 66, y: 20, angle: 0, cols: 2, rows: 3, levels: 2, seed: 11, hue: HUE.quay },
  { kind: "yard", x: 66, y: 34, angle: 0, cols: 2, rows: 3, levels: 3, seed: 12, hue: HUE.quay },
  { kind: "bay", x: 88, y: 20, angle: 0, length: 14, width: 9 },
  { kind: "stuff", x: 87, y: 18, angle: 0.3, seed: 8 },

  // Шпилька вокруг крана.
  { kind: "crane", x: 122, y: 27, angle: 0, span: 24, number: 3 },
  { kind: "yard", x: 116, y: 29, angle: 0, cols: 1, rows: 3, levels: 2, seed: 21, hue: HUE.hairpin },
  { kind: "yard", x: 130, y: 25, angle: 0, cols: 1, rows: 3, levels: 1, seed: 25, hue: HUE.hairpin },
  { kind: "container", x: 104, y: 20, angle: 0, color: HUE.hairpin },
  { kind: "container", x: 118, y: 14.4, angle: 0, color: HUE.hairpin },
  { kind: "stuff", x: 106, y: 38, angle: 0.4, seed: 4 },
  { kind: "bay", x: 104, y: 29, angle: 0, length: 9, width: 12 },
  { kind: "ship", x: 183, y: 6, angle: 1.5708, length: 92, beam: 18, color: 0x7a2f24, seed: 9 },
  { kind: "quay-crane", x: 166.6, y: 20, angle: 1.5708, reach: 24, number: 4 },

  // S-поворот между контейнерами.
  { kind: "yard", x: 74, y: 52, angle: 0.08, cols: 2, rows: 4, levels: 2, seed: 31, hue: HUE.bends },
  { kind: "yard", x: 72, y: 80, angle: 1.5, cols: 2, rows: 3, levels: 2, seed: 32, hue: HUE.bends },
  { kind: "yard", x: 73, y: 110, angle: 1.62, cols: 2, rows: 3, levels: 3, seed: 33, hue: HUE.bends },
  { kind: "yard", x: 75, y: 139, angle: 1.62, cols: 1, rows: 3, levels: 2, seed: 34, hue: HUE.bends },
  { kind: "yard", x: 111, y: 92, angle: 1.52, cols: 2, rows: 3, levels: 2, seed: 35, hue: HUE.bends },
  { kind: "yard", x: 111, y: 122, angle: 1.62, cols: 2, rows: 3, levels: 2, seed: 36, hue: HUE.bends },
  { kind: "yard", x: 126, y: 104, angle: 1.57, cols: 3, rows: 2, levels: 3, seed: 37, hue: HUE.bends },
  { kind: "warehouse", x: 121, y: 152, angle: 1.62, length: 30, width: 18, height: 7, color: 0x6f8a8c, number: 1 },
  { kind: "stuff", x: 104, y: 143, angle: 0.2, seed: 6 },
  { kind: "container", x: 119, y: 77.6, angle: 0.1, color: BLUE },

  { kind: "truck", x: 107, y: 73, angle: -0.73, cab: 0xf2b01c, load: GREY },
  { kind: "bay", x: 60, y: 68, angle: 0.08, length: 20, width: 8 },
  { kind: "stuff", x: 67, y: 64.5, angle: 0, seed: 16 },
  { kind: "mast", x: 81.5, y: 95, angle: 1.57 },
  { kind: "mast", x: 102, y: 108, angle: 1.57 },
  { kind: "mast", x: 88, y: 48, angle: 0 },
  { kind: "forklift", x: 82, y: 62, angle: 2 },

  // Развилка: ряд на острове и склад внутри круга.
  { kind: "container", x: 35, y: 215.2, angle: -0.62, color: HUE.fork },
  { kind: "container", x: 20.4, y: 219.4, angle: 0, color: TEAL },
  { kind: "container", x: 4.6, y: 212, angle: 0.95, color: HUE.fork },
  { kind: "warehouse", x: 40, y: 173, angle: -0.68, length: 32, width: 16, height: 7, color: 0x9a6a55, number: 2 },
  { kind: "yard", x: 14, y: 178, angle: 0.83, cols: 1, rows: 3, levels: 2, seed: 41, hue: HUE.fork },
  { kind: "truck", x: 60, y: 158, angle: -0.75, cab: 0xf2b01c, load: BLUE },
  { kind: "yard", x: 98, y: 199, angle: -0.95, cols: 3, rows: 3, levels: 2, seed: 42, hue: HUE.fork },
  { kind: "warehouse", x: 76, y: 232, angle: -0.8, length: 36, width: 16, height: 7, color: 0x8b8378, number: 0 },
  { kind: "yard", x: 26, y: 250, angle: 0, cols: 3, rows: 4, levels: 2, seed: 43, hue: HUE.fork },
  { kind: "yard", x: -13, y: 243, angle: 0.75, cols: 2, rows: 3, levels: 2, seed: 44, hue: HUE.fork },
  { kind: "crane", x: 48, y: 256, angle: -0.1, span: 22, number: 5 },

  { kind: "truck", x: 70, y: 214, angle: -0.95, cab: 0xe9e6df, load: RED },
  { kind: "stuff", x: 92, y: 178, angle: 0, seed: 10 },
  { kind: "bay", x: 84, y: 198, angle: -0.95, length: 16, width: 6 },
  { kind: "forklift", x: 49, y: 236, angle: 2.4 },
  { kind: "bay", x: -6, y: 254, angle: 0.75, length: 14, width: 7 },
  { kind: "stuff", x: 0, y: 246, angle: 0, seed: 12 },

  // Прямая вдоль воды.
  { kind: "ship", x: -70, y: 125.5, angle: 1.135, length: 84, beam: 17, color: 0x2d5f63, seed: 14 },
  { kind: "quay-crane", x: -53.9, y: 123.9, angle: -2.007, reach: 22, number: 6 },
  { kind: "yard", x: -3, y: 142, angle: 1.13, cols: 2, rows: 3, levels: 2, seed: 51, hue: HUE.water },
  { kind: "yard", x: -17, y: 112, angle: 1.13, cols: 2, rows: 3, levels: 3, seed: 52, hue: HUE.water },
  { kind: "yard", x: -31, y: 82, angle: 1.2, cols: 2, rows: 3, levels: 2, seed: 53, hue: HUE.water },

  { kind: "forklift", x: 12, y: 160, angle: 1 },
  { kind: "stuff", x: -22, y: 129, angle: 0.3, seed: 15 },
  { kind: "bay", x: -9, y: 127, angle: 1.13, length: 8, width: 7 },
  { kind: "truck", x: -44, y: 62, angle: 1.45, cab: BLUE, load: TEAL },

  // Дуга к финишу: маяк на причале виден с прямой раньше поворота.
  { kind: "warehouse", x: -28, y: 46, angle: 1.45, length: 26, width: 15, height: 6.5, color: 0x6f8a8c, number: 1 },
  { kind: "yard", x: -14, y: 24, angle: -0.45, cols: 1, rows: 3, levels: 2, seed: 54, hue: HUE.water },
  { kind: "stuff", x: -44, y: 32, angle: 0, seed: 7 },
  { kind: "lighthouse", x: -69.2, y: 17.8, angle: 0 },
  { kind: "mole", x: -88, y: 26, angle: -2.6, length: 34 },
];
