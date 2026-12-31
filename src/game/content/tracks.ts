import type { TrackDef } from "./types";

/** Что известно о трассе до её загрузки. Сами данные приходят отдельным файлом. */
export interface TrackInfo {
  id: string;
  name: string;
  load(): Promise<TrackDef>;
}
export type TrackId = string;

export const TRACKS: readonly TrackInfo[] = [
  { id: "terminal-07", name: "Термінал 07", load: async () => (await import("./terminal07")).TERMINAL_07 },
  { id: "dry-dock", name: "Сухий док", load: async () => (await import("./dryDock")).DRY_DOCK },
  { id: "quarry", name: "Кар'єр", load: async () => (await import("./quarry")).QUARRY },
  { id: "neon-city", name: "Неонове місто", load: async () => (await import("./neonCity")).NEON_CITY },
  { id: "red-dunes", name: "Червоні дюни", load: async () => (await import("./redDunes")).RED_DUNES },
  { id: "cloud-pass", name: "Хмарний перевал", load: async () => (await import("./cloudPass")).CLOUD_PASS },
];

export const trackInfo = (id: TrackId): TrackInfo => TRACKS.find((t) => t.id === id) ?? TRACKS[0];
