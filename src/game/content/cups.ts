import type { TrackId } from "./tracks";

// Кубки: каждый — три трассы на одну тему. Новый пакет добавляется сюда, меню,
// таблица очков и сервер берут его отсюда.

export type CupId = "port" | "horizon";

export interface CupDef {
  id: CupId;
  /** «01» на карточке. */
  number: string;
  name: string;
  /** О чём он, одной строкой. */
  text: string;
  tracks: readonly TrackId[];
  /** Растёт, когда меняется набор трасс: начатые серии доигрывают на своём. */
  version: number;
}

export const CUPS: readonly CupDef[] = [
  { id: "port", number: "01", name: "Портова ліга", text: "Причали, доки і кар'єр: усе пласко, вирішує бій", tracks: ["terminal-07", "dry-dock", "quarry"], version: 1 },
  { id: "horizon", number: "02", name: "Кубок горизонту", text: "Від нічного узбережжя через пустелю на перевал", tracks: ["neon-city", "red-dunes", "cloud-pass"], version: 1 },
];

export const isCup = (id: unknown): id is CupId => CUPS.some((c) => c.id === id);
export const cupDef = (id: unknown): CupDef => CUPS.find((c) => c.id === id) ?? CUPS[0];
/** Кубок, в котором есть эта трасса. */
export const cupWith = (track: TrackId): CupDef => CUPS.find((c) => c.tracks.includes(track)) ?? CUPS[0];
