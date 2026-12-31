import type { CupId } from "./cups";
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

/** Рисунок на кузове. Заводской есть сразу, остальные дают за первую победу в своём кубке. */
export type LiveryId = "factory" | "port" | "horizon";
export const LIVERIES: readonly { id: LiveryId; name: string; cup: CupId | null }[] = [
  { id: "factory", name: "Заводська", cup: null },
  { id: "port", name: "Портова", cup: "port" },
  { id: "horizon", name: "Горизонт", cup: "horizon" },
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
