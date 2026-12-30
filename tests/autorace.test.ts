import { beforeAll, describe, expect, it } from "vitest";
import { LAPS } from "../src/game/match";
import { loadPhysics } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { AutoRace, track } from "./helpers";

beforeAll(loadPhysics);

/** Сколько секунд подряд машина почти стоит. */
const STILL_SPEED = 3;

describe("20 автогонок", () => {
  const races = Array.from({ length: 20 }, (_, i) => i + 1);
  const places: number[] = [];
  const laps: number[] = [];

  it.each(races)("гонка %i: все четыре финишируют, ворота по порядку, никто не застрял", (seed) => {
    const race = new AutoRace(seed);
    const { sim, player } = race.match;
    const still = race.racers.map(() => 0);
    let longest = 0;
    race.run(
      () => race.finished,
      180,
      () => {
        if (sim.countdown > 0) return;
        race.racers.forEach((r, i) => {
          const slow = Math.hypot(r.car.vx, r.car.vy) < STILL_SPEED && r.race.time > 1.5;
          still[i] = slow ? still[i] + 1 / 60 : 0;
          longest = Math.max(longest, still[i]);
        });
      },
    );
    expect(race.finished).toBe(true);
    for (const r of race.racers) {
      expect(r.race.laps).toHaveLength(LAPS);
      // Старт и все ворота каждого круга, без пропусков.
      expect(r.race.splits).toHaveLength(1 + LAPS * track.gates.length);
      expect(r.race.splits).toEqual([...r.race.splits].sort((a, b) => a - b));
      expect(r.race.finish!).toBeLessThan(120);
      if (r !== player) laps.push(...r.race.laps.map((l) => l.time));
    }
    // Возврат срабатывает через 2 с, потом машина разгоняется.
    expect(longest).toBeLessThan(3);
    places.push(sim.placeOf(player));
  });

  it("соперников можно обогнать, но не даром: автопилот то выигрывает, то нет", () => {
    expect(places).toHaveLength(races.length);
    const wins = places.filter((p) => p === 1).length;
    // Соперники средние: водитель без оружия и гоночной линии побеждает изредка.
    expect(wins).toBeGreaterThanOrEqual(1);
    expect(wins).toBeLessThanOrEqual(17);
  });

  it("круг соперника укладывается в целевые 30–40 с", () => {
    laps.sort((a, b) => a - b);
    expect(laps[0]).toBeGreaterThan(29);
    expect(laps[Math.floor(laps.length * 0.95)]).toBeLessThan(40);
  });
});

describe("игрок мешает", () => {
  // Метры, где машина игрока встаёт поперёк планов: шпилька и обе части развилки.
  it.each([165, 380, 420])("встал на метре %i и стоит: соперники объезжают и финишируют", (at) => {
    const race = new AutoRace(at);
    const { match } = race;
    const rivals = race.racers.slice(1);
    const parked = { ...createCommands(), brake: true };
    race.run(() => match.player.race.lap >= 1 && match.player.location.progress > at);
    while (rivals.some((r) => r.race.finish === null) && match.sim.time < 180) match.step(parked);
    for (const r of rivals) expect(r.race.finish).toBeLessThan(125);
    expect(match.player.race.finish).toBeNull();
    expect(match.sim.placeOf(match.player)).toBe(4);
  });
});
