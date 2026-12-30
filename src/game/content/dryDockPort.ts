import type { PropDef } from "./types";

// Верфь вокруг «Сухого дока». Координаты карты, метры. Тест проверяет, что
// ничего не стоит на дороге.

const RED = 0xb8472c;
const BLUE = 0x3a6f94;
const TEAL = 0x3f8f8c;
const GREY = 0xa9b0b2;
const SAND = 0xd9b13f;
const BRICK = 0x9a6a55;
/** Грунтовка блоков корпуса. */
const PRIMER = { red: 0xa8553d, green: 0x6d8b76, grey: 0x98a2a6 };

export const DRY_DOCK_PORT: readonly PropDef[] = [
  // Большой док у первой прямой: танкер на кильблоках, над ним краны.
  { kind: "basin", x: 98, y: 33, angle: 0, length: 116, width: 27, depth: 7, ship: { length: 96, beam: 16, color: RED, seed: 3 } },
  { kind: "weld", x: 78, y: 23.6, angle: 0, h: 0.8 },
  { kind: "weld", x: 112, y: 23.6, angle: 0, h: 0.8 },
  { kind: "quay-crane", x: 72, y: 52.4, angle: 0, reach: 20, number: 4 },
  { kind: "quay-crane", x: 128, y: 52.4, angle: 0, reach: 20, number: 3 },
  { kind: "stuff", x: 44, y: 14.6, angle: 0, seed: 3 },
  { kind: "truck", x: 62, y: 14.4, angle: 0, cab: SAND, load: GREY },
  { kind: "container", x: 82, y: 14.4, angle: 0, color: TEAL },
  { kind: "container", x: 96, y: 14.4, angle: 0, color: RED },
  { kind: "forklift", x: 112, y: 14.2, angle: 0.4 },
  { kind: "stuff", x: 124, y: 14.4, angle: 0.2, seed: 8 },
  { kind: "container", x: 140, y: 14.4, angle: 0, color: BLUE },
  { kind: "mast", x: 164, y: 32, angle: 0 },
  { kind: "stuff", x: 170, y: 40, angle: 0.5, seed: 11 },
  { kind: "container", x: 168, y: 22, angle: 1.57, color: GREY },
  { kind: "bay", x: 178, y: 32, angle: 1.5708, length: 20, width: 8 },

  // Второй док внутри круга: пустой, ждёт следующее судно.
  { kind: "basin", x: 14, y: 82, angle: 1.5708, length: 92, width: 24, depth: 6.5, ship: { length: 66, beam: 13, color: BLUE, seed: 6 } },
  { kind: "weld", x: 21.6, y: 96, angle: 0, h: 0.8 },
  { kind: "quay-crane", x: -9, y: 70, angle: -1.5708, reach: 20, number: 7 },
  { kind: "quay-crane", x: -9, y: 104, angle: -1.5708, reach: 20, number: 6 },
  { kind: "warehouse", x: 48, y: 86, angle: 1.5708, length: 44, width: 17, height: 8, color: BRICK, number: 1 },
  { kind: "truck", x: 33, y: 60, angle: 1.5708, cab: RED, load: SAND },
  { kind: "forklift", x: 34, y: 108, angle: 2 },
  { kind: "stuff", x: 35, y: 116, angle: 0, seed: 4 },
  { kind: "yard", x: 48, y: 55, angle: 0, cols: 1, rows: 3, levels: 2, seed: 12 },
  { kind: "mast", x: 31, y: 48, angle: 0 },
  { kind: "bay", x: -22, y: 30, angle: 0.9, length: 16, width: 8 },
  { kind: "hull", x: 8, y: 22.5, angle: 0, length: 22, beam: 13, height: 6, color: PRIMER.red },
  { kind: "container", x: -16, y: 40, angle: 1.2, color: TEAL },
  { kind: "stuff", x: -28, y: 58, angle: 0.4, seed: 5 },
  { kind: "hull", x: -28, y: 86, angle: 1.5708, length: 22, beam: 10, height: 5, color: PRIMER.green },
  { kind: "container", x: -26, y: 112, angle: 1.3, color: RED },
  { kind: "truck", x: -12, y: 134, angle: 0.4, cab: 0xe9e6df, load: TEAL },

  // Цех внутри правого полукольца.
  { kind: "warehouse", x: 118, y: 83, angle: 0, length: 52, width: 16, height: 7.5, color: 0x6f8a8c, number: 2 },
  { kind: "stuff", x: 87, y: 80, angle: 0.3, seed: 6 },
  { kind: "container", x: 88, y: 86, angle: 1.4, color: SAND },
  { kind: "forklift", x: 149, y: 78, angle: 1 },
  { kind: "yard", x: 154, y: 86, angle: 0, cols: 1, rows: 3, levels: 1, seed: 15 },

  // Сборка блоков корпуса между цехом и задней прямой.
  { kind: "crane", x: 116, y: 127, angle: 0, span: 24, number: 5 },
  { kind: "hull", x: 116, y: 127, angle: 0, length: 19, beam: 12, height: 5.2, color: PRIMER.grey },
  { kind: "hull", x: 80, y: 123, angle: 0, length: 22, beam: 11, height: 6, color: PRIMER.red },
  { kind: "truck", x: 82, y: 138, angle: 0, cab: BLUE, load: GREY },
  { kind: "bay", x: 54, y: 126, angle: 0, length: 18, width: 10 },
  { kind: "stuff", x: 54, y: 126, angle: 0.2, seed: 7 },
  { kind: "warehouse", x: 44, y: 137.5, angle: 0, length: 30, width: 9, height: 5, color: 0x8b8378, number: 0 },
  { kind: "yard", x: 142, y: 127, angle: 1.5708, cols: 1, rows: 3, levels: 2, seed: 23 },
  { kind: "mast", x: 98, y: 140, angle: 0 },

  // Остров между морской дугой и короткой веткой.
  { kind: "yard", x: -57, y: 92, angle: 1.5, cols: 1, rows: 3, levels: 2, seed: 31 },
  { kind: "container", x: -57, y: 74, angle: 1.62, color: SAND },
  { kind: "stuff", x: -58, y: 62, angle: 0, seed: 9 },
  { kind: "container", x: -57.5, y: 50, angle: 1.85, color: BLUE },
  { kind: "container", x: -54, y: 110, angle: 1.2, color: TEAL },

  // Море: суда на рейде и у стенки, волнорез с маяком.
  { kind: "ship", x: 92, y: -34, angle: 0, length: 100, beam: 18, color: 0x27496b, seed: 5 },
  { kind: "quay-crane", x: 60, y: -14.6, angle: 0, reach: 22, number: 1 },
  { kind: "quay-crane", x: 116, y: -14.6, angle: 0, reach: 22, number: 2 },
  { kind: "ship", x: -104, y: 78, angle: 1.5708, length: 78, beam: 15, color: 0x2d5f63, seed: 14 },
  { kind: "mole", x: -62, y: -20, angle: 3.6, length: 38 },
  { kind: "lighthouse", x: -76.3, y: -27, angle: 0 },

  // За задней прямой и восточным полукольцом.
  { kind: "warehouse", x: 16, y: 178, angle: 0, length: 46, width: 18, height: 8, color: 0x8b8378, number: 0 },
  { kind: "warehouse", x: 68, y: 178, angle: 0, length: 40, width: 18, height: 8, color: BRICK, number: 1 },
  { kind: "yard", x: 108, y: 176, angle: 0, cols: 2, rows: 4, levels: 2, seed: 41 },
  { kind: "hull", x: 140, y: 178, angle: 0, length: 26, beam: 14, height: 7, color: PRIMER.green },
  { kind: "truck", x: 92, y: 169, angle: 0, cab: SAND, load: RED },
  { kind: "hull", x: -26, y: 172, angle: 0.35, length: 22, beam: 12, height: 6, color: PRIMER.red },
  { kind: "stuff", x: 44, y: 169, angle: 0, seed: 10 },
  { kind: "mast", x: 124, y: 168, angle: 0 },
  { kind: "yard", x: 186, y: 126, angle: 1.5708, cols: 2, rows: 3, levels: 2, seed: 44 },
  { kind: "warehouse", x: 186, y: 98, angle: 1.3, length: 26, width: 16, height: 7, color: 0x6f8a8c, number: 2 },
  { kind: "container", x: 172, y: 100, angle: 0.8, color: RED },
  { kind: "yard", x: 186, y: 156, angle: 0.9, cols: 2, rows: 3, levels: 2, seed: 45 },
  { kind: "stuff", x: 172, y: 90, angle: 0, seed: 13 },
  { kind: "bay", x: 164, y: 96, angle: 0.9, length: 10, width: 6 },
];
