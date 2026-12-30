import { DRY_DOCK_PORT } from "./dryDockPort";
import type { TrackDef } from "./types";

/**
 * «Сухий док», вторая трасса: полукольца и длинные прямые, две широкие зоны
 * обгона. Скорость важнее разгона. Движение против часовой стрелки.
 */
export const DRY_DOCK: TrackDef = {
  id: "dry-dock",
  name: "Сухий док",
  surface: "бетон та асфальт",
  theme: "port",
  points: [
    // Прямая вдоль дока, первая зона обгона.
    { x: 0, y: 0, width: 18 },
    { x: 34, y: 0, width: 18 },
    { x: 68, y: 0, width: 18 },
    { x: 102, y: 0, width: 18 },
    { x: 136, y: 0, width: 18 },
    { x: 170, y: 0, width: 17 },
    // Полукольцо у воды.
    { x: 188.8, y: 6.1, width: 15 },
    { x: 200.4, y: 22.1, width: 15 },
    { x: 200.4, y: 41.9, width: 15 },
    { x: 188.8, y: 57.9, width: 15 },
    { x: 170, y: 64, width: 14 },
    // Между доком и цехом.
    { x: 144, y: 64, width: 13 },
    { x: 118, y: 64, width: 13 },
    { x: 92, y: 64, width: 13 },
    // Правое полукольцо вокруг крана.
    { x: 80.8, y: 67.6, width: 13 },
    { x: 73.9, y: 77.1, width: 13 },
    { x: 73.9, y: 88.9, width: 13 },
    { x: 80.8, y: 98.4, width: 13 },
    { x: 92, y: 102, width: 13 },
    { x: 116, y: 102, width: 13 },
    { x: 140, y: 102, width: 14 },
    // Левое полукольцо на заднюю прямую.
    { x: 155.3, y: 107, width: 15 },
    { x: 164.7, y: 120, width: 16 },
    { x: 164.7, y: 136, width: 16 },
    { x: 155.3, y: 149, width: 17 },
    { x: 140, y: 154, width: 18 },
    // Задняя прямая, вторая зона обгона.
    { x: 112, y: 154, width: 18 },
    { x: 84, y: 154, width: 18 },
    { x: 56, y: 154, width: 18 },
    { x: 28, y: 154, width: 17 },
    { x: 0, y: 154, width: 16 },
    // Большая дуга вдоль моря.
    { x: -26.3, y: 149.4, width: 15 },
    { x: -49.5, y: 136, width: 15 },
    { x: -66.7, y: 115.5, width: 15 },
    { x: -75.8, y: 90.4, width: 15 },
    { x: -75.8, y: 63.6, width: 15 },
    { x: -66.7, y: 38.5, width: 15 },
    { x: -49.5, y: 18, width: 15 },
    { x: -26.3, y: 4.6, width: 16 },
  ],
  branches: [
    {
      // Мимо доков внутри дуги: короче, но с двумя тесными поворотами и зарядом.
      id: "docks",
      from: 694,
      to: 902,
      points: [
        { x: -33, y: 137, width: 11 },
        { x: -43, y: 119, width: 10 },
        { x: -46, y: 98, width: 10 },
        { x: -46, y: 77, width: 10 },
        { x: -46, y: 56, width: 10 },
        { x: -43, y: 35, width: 10 },
        { x: -33, y: 17, width: 11 },
      ],
    },
  ],
  gates: [0, 120, 222, 320, 395, 470, 560, 660, 800, 905],
  strips: [
    { id: "ring", path: "main", from: 192, to: 236, offset: 4.4, width: 3.4 },
    { id: "docks", path: "docks", from: 58, to: 104, offset: 0, width: 3.4 },
  ],
  // Мимо доков лежит заряд. С нитро в придачу эта ветка трём машинам из четырёх
  // не стоила бы времени, поэтому награды разнесены: здесь щит, а нитро у моря.
  pickups: [
    {
      id: "fork",
      spots: [
        { path: "docks", at: 45, offset: 0, items: ["shield"], sign: { at: 690, offset: -3 } },
        { path: "main", at: 742, offset: 0, items: ["nitro"], sign: { at: 690, offset: 3 } },
      ],
    },
    // Второй раз за круг, вдали от развилки.
    {
      id: "straight",
      spots: [
        { path: "main", at: 330, offset: -3, items: ["impulse", "interceptor", "repair"] },
        { path: "main", at: 330, offset: 3, items: ["impulse", "repair", "interceptor"] },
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
    { name: "Пряма вздовж доку", from: 0, to: 170 },
    { name: "Півкільце біля води", from: 170, to: 271 },
    { name: "Цех", from: 271, to: 456 },
    { name: "Заднє півкільце", from: 456, to: 538 },
    { name: "Задня пряма", from: 538, to: 678 },
    { name: "Морська дуга", from: 678, to: 920 },
  ],
  shore: { from: 745, to: 1175, margin: 9, beyond: [{ x: 214, y: 74 }, { x: 240, y: 86 }] },
  arrows: [30, 110, 290, 330, 430, 560, 640, 720, 860],
  props: DRY_DOCK_PORT,
};
