import { RIVALS } from "../../src/game/content/rivals";
import { botEntrant, type Entrant, equalSpec, type Look, type RaceStart, SEATS } from "../../src/online/room";
import { TRACK_KITS } from "../../tests/helpers";

export const LOOK: Look = { car: "shershen", paint: "yellow", front: "rocket", trap: "oil", drift: false };
export const PEOPLE = ["Оля", "Іван", "Макс", "Ніка"] as const;
/** Машины и оружие у людей разные: так за один заезд проверяется больше. */
const LOOKS: readonly Look[] = [LOOK, { ...LOOK, car: "skat", front: "shotgun", trap: "mine" }, { ...LOOK, car: "buksyr", paint: "blue" }, { ...LOOK, car: "kashalot", trap: "mine" }];

/** Условия заезда: люди с первых мест, на остальных боты. */
export function raceOf(track = TRACK_KITS[0].id, options: { seed?: number; humans?: number; bots?: number; drift?: boolean } = {}): RaceStart {
  const { seed = 5, humans = 2, drift = false } = options;
  const { bots = SEATS - humans } = options;
  const people = LOOKS.slice(0, humans).map((look, seat): Entrant => ({ id: `p${seat + 1}`, seat, name: PEOPLE[seat], bot: false, paint: look.paint, spec: equalSpec(look), drift }));
  const rest = RIVALS.slice(0, bots).map((r, i) => ({ ...botEntrant(r, humans + i), drift }));
  return { n: 1, race: "00000000-0000-4000-8000-000000000001", track, level: "normal", seed, entrants: [...people, ...rest], rated: false, own: false, stage: null };
}
