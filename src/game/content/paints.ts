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
  { id: "port", name: "Портова" },
];

export const paintOf = (id: PaintId): PaintDef => PAINTS.find((p) => p.id === id) ?? PAINTS[0];

/**
 * Цвета на заезд. Каждый по очереди берёт свой, занятый меняет на тот, который
 * никому не нужен: на трассе всегда четыре разных цвета.
 */
export function distinct(teams: readonly TeamDef[]): TeamDef[] {
  const wanted = new Set(teams.map((t) => t.color));
  const spare = PAINTS.map((p) => p.color).filter((c) => !wanted.has(c));
  const taken = new Set<number>();
  return teams.map((team) => {
    const color = taken.has(team.color) ? (spare.shift() ?? team.color) : team.color;
    taken.add(color);
    return { ...team, color };
  });
}

/** Гонка с ботами: игрок в выбранном цвете, соперник с таким же перекрашивается. */
export const assignPaints = ([player, ...rivals]: readonly TeamDef[], paint: PaintId): TeamDef[] =>
  distinct([{ ...player, color: paintOf(paint).color }, ...rivals]);
