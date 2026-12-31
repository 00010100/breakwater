import { TERMINAL_07 } from "../src/game/content/terminal07";
import { buildTrack } from "../src/game/sim/track";

/** Стадион: две прямые длиной straight и два поворота влево радиуса r. На нём меряется дрифт. */
export const stadium = (r: number, straight = 160) => {
  const n = 12;
  const width = 13;
  const along = Array.from({ length: Math.round(straight / 10) + 1 }, (_, i) => i * 10);
  const turn = Array.from({ length: n - 1 }, (_, i) => ((i + 1) * Math.PI) / n);
  return buildTrack({
    ...TERMINAL_07,
    id: `stadium-${r}`,
    points: [
      ...along.map((x) => ({ x, y: 0, width })),
      ...turn.map((a) => ({ x: straight + r * Math.sin(a), y: r - r * Math.cos(a), width })),
      ...along.map((x) => ({ x: straight - x, y: 2 * r, width })),
      ...turn.map((a) => ({ x: -r * Math.sin(a), y: r + r * Math.cos(a), width })),
    ],
    branches: [],
    gates: [0, straight + r * 1.5, straight * 1.5 + 4 * r],
    strips: [],
    crates: [],
    props: [],
    sections: [],
  });
};
