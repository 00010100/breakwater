import type { TeamDef } from "./rivals";

/** Цвет кузова, который выбирают в гараже. */
export interface PaintDef {
  id: string;
  name: string;
  color: number;
}

export const PAINTS: readonly PaintDef[] = [
  { id: "yellow", name: "Жовтий", color: 0xf5b70a },
  { id: "red", name: "Червоний", color: 0xd8432e },
  { id: "blue", name: "Синій", color: 0x3b7ddd },
  { id: "green", name: "Зелений", color: 0x8fb82e },
];

export type PaintId = string;

/** Рисунок на кузове. Заводской есть сразу, командный дают за победу в кубке. */
export type LiveryId = "factory" | "port";
export const LIVERIES: readonly { id: LiveryId; name: string }[] = [
  { id: "factory", name: "Заводська" },
  { id: "port", name: "Портова команда" },
];

export const paintOf = (id: PaintId): PaintDef => PAINTS.find((p) => p.id === id) ?? PAINTS[0];

/**
 * Цвета на заезд. Соперник, чей цвет выбрал игрок, берёт тот, что остался
 * свободным: на трассе всегда четыре разных цвета.
 */
export function assignPaints(teams: readonly TeamDef[], playerPaint: PaintId): TeamDef[] {
  const mine = paintOf(playerPaint).color;
  const [player, ...rivals] = teams;
  const taken = new Set([mine, ...rivals.map((r) => r.color).filter((c) => c !== mine)]);
  const free = PAINTS.map((p) => p.color).filter((c) => !taken.has(c));
  return [
    { ...player, color: mine },
    ...rivals.map((r) => (r.color === mine ? { ...r, color: free.shift() ?? r.color } : r)),
  ];
}
