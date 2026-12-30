import { landed, type SimEvent, type WorldEvent } from "./sim/types";

/** Выстрелы переднего модуля одной машины. Каждый кончается промахом, блоком, чужой миной или попаданием. */
export interface Shots {
  fired: number;
  missed: number;
  /** Ушло в щит или в защиту после пробоя. */
  blocked: number;
  hit: number;
  /** Сколько раз они пробили броню. */
  breached: number;
  /** Сколько брони они сняли на самом деле. */
  damage: number;
  /** Сколько ракет поймали чужие мины. */
  caught: number;
}

export const noShots = (): Shots => ({ fired: 0, missed: 0, blocked: 0, hit: 0, breached: 0, damage: 0, caught: 0 });

/** Дописать такт в счёт машины id. own — её события, world — события на трассе. */
export function countShots(shots: Shots, id: string, own: readonly SimEvent[], world: readonly WorldEvent[]): void {
  for (const e of world) {
    if (e.type === "intercept" && e.of === id && e.cause === "rocket") shots.caught += 1;
    if (!("by" in e) || e.by !== id) continue;
    if (e.type === "launch" || e.type === "shot") shots.fired += 1;
    if (e.type === "blast" && e.cause === "rocket" && !e.hit) shots.missed += 1;
    if (e.type === "shot" && e.ends.every((end) => !end.hit)) shots.missed += 1;
  }
  const results = own.filter((e) => e.type === "scored");
  for (const e of results) {
    if (e.cause !== "rocket" && e.cause !== "shotgun") continue;
    if (e.result === "breach") shots.breached += 1;
    shots.damage += e.damage;
    if (e.cause === "rocket") shots[landed(e.result) ? "hit" : "blocked"] += 1;
  }
  // Сколько бы зарядов дроби ни долетело, выстрел был один.
  const pellets = results.filter((e) => e.cause === "shotgun");
  if (pellets.length > 0) shots[pellets.some((e) => landed(e.result)) ? "hit" : "blocked"] += 1;
}
