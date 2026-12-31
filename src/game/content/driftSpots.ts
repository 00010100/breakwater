import type { TrackId } from "./tracks";

/** Как бот дрифтует: plain — только в понятных дугах, chosen — во всех выбранных местах. */
export type DriftStyle = "plain" | "chosen";

/** Где бот входит в занос: метры главного пути. */
export interface DriftSpot {
  /** Здесь он нажимает тормоз. */
  at: number;
  /** А здесь уже выравнивается. */
  to: number;
  /** Куда поворот: 1 — вправо, -1 — влево. */
  way: 1 | -1;
  /** Во сколько раз быстрее обычного подъезжает. */
  rush: number;
  /** Длинная ровная дуга: справится и средний. */
  plain: boolean;
}

/**
 * Места подобраны перебором по всем машинам: здесь занос всегда доходит до
 * ускорения и не задевает борт. В тесных шпильках он только теряет время.
 */
export const DRIFT_SPOTS: Readonly<Record<TrackId, readonly DriftSpot[]>> = {
  "terminal-07": [
    { at: 145, to: 185, way: -1, rush: 1, plain: false },
    { at: 617, to: 670, way: -1, rush: 1, plain: true },
  ],
  "dry-dock": [
    { at: 212, to: 250, way: -1, rush: 1, plain: true },
    { at: 462, to: 519, way: -1, rush: 1, plain: false },
  ],
  quarry: [
    { at: 478, to: 511, way: -1, rush: 1, plain: false },
    { at: 578, to: 605, way: -1, rush: 1, plain: true },
  ],
  // Конец бульвара, поворот на эстакаде и спуск с неё.
  "neon-city": [
    { at: 160, to: 252, way: -1, rush: 1, plain: true },
    { at: 330, to: 368, way: -1, rush: 1, plain: false },
    { at: 465, to: 505, way: 1, rush: 1, plain: true },
  ],
  // Первая песчаная дуга и возвращение к станции.
  "red-dunes": [
    { at: 185, to: 235, way: -1, rush: 1, plain: true },
    { at: 635, to: 749, way: -1, rush: 1, plain: false },
  ],
  // Обе шпильки и дуга за гребнем.
  "cloud-pass": [
    { at: 175, to: 221, way: -1, rush: 1, plain: false },
    { at: 275, to: 309, way: 1, rush: 1, plain: false },
    { at: 435, to: 523, way: -1, rush: 1, plain: true },
  ],
};

export const spotsFor = (track: TrackId, style: DriftStyle): readonly DriftSpot[] =>
  (DRIFT_SPOTS[track] ?? []).filter((s) => style === "chosen" || s.plain);
