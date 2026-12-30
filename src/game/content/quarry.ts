import type { TrackDef } from "./types";

/**
 * «Кар'єр», третья трасса: серпантин с открытой грунтовой обочиной. На грунте
 * машина теряет скорость, на коротких выходах важны разгон и дробовик.
 * Движение против часовой стрелки, дорога везде плоская.
 */
export const QUARRY: TrackDef = {
  id: "quarry",
  name: "Кар'єр",
  surface: "асфальт і ґрунт",
  theme: "quarry",
  points: [
    // Прямая у дробилки.
    { x: 0, y: 0, width: 19, verge: 3 },
    { x: 21, y: 0, width: 19, verge: 3 },
    { x: 42, y: 0, width: 19, verge: 3 },
    { x: 63, y: 0, width: 19, verge: 3.4 },
    { x: 84, y: 0, width: 18, verge: 3.6 },
    // Серпантин: три шпильки подряд.
    { x: 94, y: 3.2, width: 18, verge: 3.6 },
    { x: 100.2, y: 11.7, width: 18, verge: 3.6 },
    { x: 100.2, y: 22.3, width: 18, verge: 3.6 },
    { x: 94, y: 30.8, width: 18, verge: 3.6 },
    { x: 84, y: 34, width: 17, verge: 3.4 },
    { x: 61, y: 34, width: 16.5, verge: 3.2 },
    { x: 38, y: 34, width: 17, verge: 3.4 },
    { x: 29.2, y: 36.9, width: 17, verge: 3.4 },
    { x: 23.7, y: 44.4, width: 17, verge: 3.4 },
    { x: 23.7, y: 53.6, width: 17, verge: 3.4 },
    { x: 29.2, y: 61.1, width: 17, verge: 3.4 },
    { x: 38, y: 64, width: 17, verge: 3.4 },
    { x: 58, y: 64, width: 16.5, verge: 3.2 },
    { x: 78, y: 64, width: 16.5, verge: 3.2 },
    { x: 98, y: 64, width: 17.5, verge: 3.6 },
    { x: 108.2, y: 67.1, width: 18, verge: 3.6 },
    { x: 114.8, y: 75.5, width: 18, verge: 3.6 },
    { x: 115.5, y: 86.1, width: 18, verge: 3.6 },
    { x: 110.1, y: 95.3, width: 18, verge: 3.6 },
    { x: 100.5, y: 99.8, width: 17.5, verge: 3.4 },
    { x: 84, y: 102, width: 16, verge: 3 },
    // Короткий путь сквозь выемку: узко, обочины почти нет.
    { x: 66, y: 102, width: 14, verge: 2 },
    { x: 46, y: 98, width: 11.6, verge: 1.4 },
    { x: 26, y: 95.5, width: 11.6, verge: 1.4 },
    { x: 6, y: 98, width: 11.6, verge: 1.4 },
    { x: -14, y: 103, width: 13, verge: 1.8 },
    // Спуск вдоль белой стены.
    { x: -34, y: 104, width: 16, verge: 3 },
    { x: -48, y: 95, width: 17, verge: 3.2 },
    { x: -52.5, y: 79, width: 17, verge: 3.2 },
    { x: -47, y: 62, width: 17, verge: 3.2 },
    { x: -45, y: 44, width: 17, verge: 3.2 },
    { x: -45, y: 26, width: 17.5, verge: 3.2 },
    { x: -36, y: 9, width: 18, verge: 3.2 },
    { x: -19, y: 1, width: 19, verge: 3 },
  ],
  branches: [
    {
      // Вокруг останца по верхней площадке: длиннее, зато с зарядом.
      id: "upper",
      from: 366,
      to: 492,
      points: [
        { x: 60, y: 105, width: 14, verge: 2.2 },
        { x: 45, y: 114.5, width: 13.4, verge: 2.2 },
        { x: 28, y: 125, width: 14, verge: 2.4 },
        { x: 7, y: 126, width: 14, verge: 2.4 },
        { x: -10, y: 117.5, width: 13.4, verge: 2.2 },
        { x: -25, y: 108, width: 14, verge: 2.2 },
      ],
    },
  ],
  gates: [0, 75, 112, 175, 212, 270, 320, 430, 515, 560, 600],
  strips: [
    { id: "hairpin", path: "main", from: 92, to: 130, offset: 3.4, width: 3.2 },
    { id: "upper", path: "upper", from: 48, to: 92, offset: 0, width: 3.2 },
  ],
  // Ветки по времени равны, а заряд лежит на верхней. Поэтому нитро на нижней.
  pickups: [
    {
      id: "fork",
      spots: [
        { path: "main", at: 405, offset: 0, items: ["nitro"], sign: { at: 353, offset: -3 } },
        { path: "upper", at: 39, offset: 0, items: ["shield"], sign: { at: 353, offset: 3 } },
      ],
    },
    // Второй раз за круг, вдали от развилки.
    {
      id: "straight",
      spots: [
        { path: "main", at: 44, offset: -3.4, items: ["impulse", "interceptor", "repair"] },
        { path: "main", at: 44, offset: 3.4, items: ["impulse", "repair", "interceptor"] },
      ],
    },
  ],
  grid: [
    { at: -8, offset: -2.8 },
    { at: -14, offset: 2.8 },
    { at: -20, offset: -2.8 },
    { at: -26, offset: 2.8 },
  ],
  sections: [
    { name: "Дробарка", from: 0, to: 84 },
    { name: "Серпантин", from: 84, to: 345 },
    { name: "Останець", from: 345, to: 492 },
    { name: "Біла стіна", from: 492, to: 627 },
  ],
  arrows: [20, 66, 152, 238, 262, 345, 540, 575],
  props: [
    // Дробилка в середине карьера, рядом техника и готовый камень.
    { kind: "crusher", x: -3, y: 32, angle: 0.12 },
    { kind: "excavator", x: -24, y: 36, angle: 2.2 },
    { kind: "dumper", x: -21, y: 24, angle: 0.3, loaded: true },
    { kind: "heap", x: -29, y: 45, angle: 0, radius: 5, color: 0xefe8d8 },
    { kind: "blocks", x: 2, y: 15.5, angle: 0.02, cols: 4, rows: 1, seed: 4 },
    { kind: "conveyor", x: 9, y: 78, angle: 2.4, length: 15 },
    { kind: "crates", x: 13, y: 24, angle: 0.2, seed: 5 },
    { kind: "mast", x: 13, y: 60, angle: 1.2 },
    // Снаружи у прямой: бытовки и техника.
    { kind: "container", x: 14, y: -17, angle: 0, color: 0xb8472c },
    { kind: "container", x: 28, y: -17.5, angle: 0.05, color: 0xe6dcc8 },
    { kind: "dumper", x: 52, y: -18.5, angle: 0.1, loaded: false },
    { kind: "mast", x: 40, y: -16, angle: 0 },
    { kind: "blocks", x: 76, y: -19, angle: 0.05, cols: 3, rows: 2, seed: 6 },
    { kind: "crates", x: 3, y: -16, angle: 0.4, seed: 2 },
    // Белая стена: распиленные блоки.
    { kind: "blocks", x: -72, y: 86, angle: 1.5, cols: 4, rows: 2, seed: 7 },
    { kind: "blocks", x: -66, y: 50, angle: 1.57, cols: 3, rows: 2, seed: 8 },
    { kind: "excavator", x: -65, y: 30, angle: 0.6 },
    // Верхняя площадка и серпантин.
    { kind: "conveyor", x: 40, y: 143, angle: 2.9, length: 17 },
    { kind: "dumper", x: 14, y: 143, angle: 0.15, loaded: true },
    { kind: "excavator", x: 134, y: 82, angle: 2.6 },
    { kind: "heap", x: 136, y: 96, angle: 0, radius: 6, color: 0xdcb988 },
    { kind: "blocks", x: 120, y: 20, angle: 1.57, cols: 3, rows: 1, seed: 9 },
    { kind: "mast", x: 8, y: 113, angle: 1.4 },
  ],
};
