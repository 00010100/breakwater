import type { CarDef } from "../game/content/cars";
import type { TrackDef } from "../game/content/types";

/**
 * Версия физики и правил заезда. Поднять на единицу, когда меняется код в
 * game/sim и те же нажатия дают другое время: за этим следит tests/replay.test.ts.
 * Старые испытания после этого можно смотреть, но не проехать.
 */
export const SIM_VERSION = 4;

/** Короткий отпечаток данных: FNV-1a. */
function print(data: unknown): string {
  const text = JSON.stringify(data);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** Всё, от чего зависит время круга. Вид, названия и окружение сюда не входят. */
const roadOf = ({ points, branches, gates, strips, grid }: TrackDef) => ({ points, branches, gates, strips, grid });

/** Отпечаток дороги: на другой геометрии время не сравнить. */
export const roadPrint = (track: TrackDef): string => print(roadOf(track));

/** Версия условий испытания: физика, дорога и машина с деталями. */
export const rulesOf = (track: TrackDef, car: CarDef): string => {
  const { name: _, ...drives } = car;
  return `${SIM_VERSION}.${roadPrint(track)}.${print(drives)}`;
};
