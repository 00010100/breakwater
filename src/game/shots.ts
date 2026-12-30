import type { ItemId } from "./content/items";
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

/** Что ещё машина успела за заезд: для раскрываемой детализации итогов. */
export interface Feats {
  /** Чужие ракеты, пойманные своей миной. */
  intercepts: number;
  /** Сколько раз соперники попались в свои ловушки. */
  mines: number;
  oils: number;
  /** Попадания из третьего слота: перехватчик, импульс, ЭМИ. */
  items: number;
  /** Подобранное по порядку. */
  picked: ItemId[];
  used: number;
  dumped: number;
}

export const noFeats = (): Feats => ({ intercepts: 0, mines: 0, oils: 0, items: 0, picked: [], used: 0, dumped: 0 });

/** Дописать такт в счёт машины id. */
export function countFeats(feats: Feats, id: string, own: readonly SimEvent[], world: readonly WorldEvent[]): void {
  for (const e of world) if (e.type === "use" && e.by === id) feats.used += 1;
  for (const e of own) {
    if (e.type === "intercept") feats.intercepts += 1;
    if (e.type === "pickup") feats.picked.push(e.item);
    if (e.type === "dumped") feats.dumped += 1;
    if (e.type !== "scored" || !landed(e.result)) continue;
    if (e.cause === "mine") feats.mines += 1;
    else if (e.cause === "oil") feats.oils += 1;
    else if (e.cause !== "rocket" && e.cause !== "shotgun") feats.items += 1;
  }
}
