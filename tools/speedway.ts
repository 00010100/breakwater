import { TERMINAL_07 } from "../src/game/content/terminal07";
import { buildTrack } from "../src/game/sim/track";

/** Длинная прямая для дальности ракет: стадион, 900 метров без единого поворота. */
export const speedway = buildTrack({
  ...TERMINAL_07,
  id: "speedway",
  points: [
    ...Array.from({ length: 31 }, (_, i) => ({ x: i * 30, y: 0, width: 16 })),
    ...[1, 2, 3, 4, 5].map((i) => ({ x: 900 + 60 * Math.sin((i * Math.PI) / 6), y: 60 - 60 * Math.cos((i * Math.PI) / 6), width: 16 })),
    ...Array.from({ length: 31 }, (_, i) => ({ x: 900 - i * 30, y: 120, width: 16 })),
    ...[1, 2, 3, 4, 5].map((i) => ({ x: -60 * Math.sin((i * Math.PI) / 6), y: 60 + 60 * Math.cos((i * Math.PI) / 6), width: 16 })),
  ],
  branches: [],
  gates: [0, 300, 900, 1500],
  strips: [],
  pickups: [],
  props: [],
  sections: [],
});
