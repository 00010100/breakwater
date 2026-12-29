import type { TrackDef } from "./types";

/**
 * «Термінал 07», первая трасса. Схема секций из раздела 05 концепции.
 * Движение против часовой стрелки: в плане преобладают левые повороты.
 */
export const TERMINAL_07: TrackDef = {
  id: "terminal-07",
  name: "Термінал 07",
  points: [
    // Прямая вдоль причала.
    { x: 0.0, y: 0.0, width: 16 },
    { x: 31.0, y: 0.0, width: 16 },
    { x: 62.1, y: 0.0, width: 16 },
    { x: 93.1, y: 0.0, width: 16 },
    { x: 124.2, y: 0.0, width: 16 },
    // Левая шпилька вокруг крана.
    { x: 149.7, y: 14.4, width: 16 },
    { x: 153.0, y: 30.8, width: 16 },
    { x: 146.5, y: 46.1, width: 16 },
    { x: 132.5, y: 55.0, width: 16 },
    // S-поворот между контейнерами.
    { x: 115.6, y: 57.0, width: 13 },
    { x: 100.2, y: 63.8, width: 13 },
    { x: 90.4, y: 77.6, width: 13 },
    { x: 88.8, y: 94.4, width: 13 },
    { x: 90.3, y: 111.4, width: 13 },
    { x: 91.8, y: 128.3, width: 13 },
    { x: 92.2, y: 145.3, width: 13 },
    { x: 86.0, y: 161.0, width: 13 },
    // Короткая ветка вокруг склада: узко и тесный левый поворот.
    { x: 74.4, y: 173.5, width: 13 },
    { x: 61, y: 186, width: 12 },
    { x: 47, y: 196, width: 9 },
    { x: 33, y: 206, width: 9 },
    { x: 21, y: 211, width: 9 },
    { x: 11, y: 207, width: 9 },
    { x: 5, y: 197, width: 9 },
    { x: -3, y: 187, width: 11 },
    { x: -12, y: 178, width: 13 },
    // Прямая вдоль воды.
    { x: -19.7, y: 168.6, width: 14 },
    { x: -34.5, y: 137.0, width: 14 },
    { x: -49.2, y: 105.3, width: 14 },
    // Широкая дуга к финишу.
    { x: -63.8, y: 73.6, width: 16 },
    { x: -66.9, y: 51.9, width: 16 },
    { x: -61.3, y: 30.7, width: 16 },
    { x: -47.9, y: 13.3, width: 16 },
    { x: -28.8, y: 2.6, width: 16 },
  ],
  branches: [
    {
      id: "long",
      from: 350,
      to: 505,
      points: [
        { x: 64, y: 195, width: 12 },
        { x: 46, y: 219, width: 11 },
        { x: 27, y: 229, width: 11 },
        { x: 6, y: 226, width: 11 },
        { x: -9, y: 210, width: 11 },
        { x: -20, y: 182, width: 12 },
      ],
    },
  ],
  gates: [0, 110, 168, 245, 330, 430, 515, 595, 655],
  strips: [
    // Снаружи шпильки: длиннее, зато с зарядом.
    { id: "hairpin", path: "main", from: 148, to: 188, offset: 4.2, width: 3.4 },
    { id: "long", path: "long", from: 60, to: 105, offset: 0, width: 3.4 },
  ],
  // Два ряда уступом: первый поворот левый, первое место стоит с внутренней стороны.
  grid: [
    { at: -8, offset: -2.8 },
    { at: -14, offset: 2.8 },
    { at: -20, offset: -2.8 },
    { at: -26, offset: 2.8 },
  ],
  sections: [
    { name: "Причал", from: 0, to: 125 },
    { name: "Шпилька", from: 125, to: 211 },
    { name: "S-поворот", from: 211, to: 350 },
    { name: "Розвилка", from: 350, to: 505 },
    { name: "Пряма вздовж води", from: 505, to: 585 },
    { name: "Дуга до фінішу", from: 585, to: 707 },
  ],
  shore: { from: 505, to: 825, margin: 5 },
  props: [
    // Кран внутри шпильки.
    { kind: "crane", x: 124, y: 28, angle: 0 },
    // Контейнеры по обе стороны S-поворота.
    { kind: "container", x: 100, y: 45, angle: 0.1 },
    { kind: "container", x: 86, y: 47, angle: 0.1 },
    { kind: "container", x: 72, y: 78, angle: 1.5 },
    { kind: "container", x: 73, y: 94, angle: 1.55 },
    { kind: "container", x: 74, y: 110, angle: 1.65 },
    { kind: "container", x: 112, y: 82, angle: 1.4 },
    { kind: "container", x: 109, y: 98, angle: 1.6 },
    { kind: "container", x: 110, y: 114, angle: 1.65 },
    // Ряд контейнеров на острове между ветками.
    { kind: "container", x: 35, y: 215, angle: -0.65 },
    { kind: "container", x: 20, y: 219.5, angle: 0 },
    { kind: "container", x: 4, y: 211, angle: 0.95 },
    // Склад внутри круга.
    { kind: "warehouse", x: 40, y: 172, angle: -0.78 },
    { kind: "warehouse", x: 20, y: 30, angle: 0 },
    { kind: "container", x: 0, y: 148, angle: 1.13 },
    { kind: "container", x: -12, y: 120, angle: 1.13 },
    { kind: "container", x: -26, y: 92, angle: 1.13 },
    { kind: "container", x: -40, y: 55, angle: 1.57 },
    { kind: "container", x: -26, y: 27, angle: -0.6 },
  ],
};
