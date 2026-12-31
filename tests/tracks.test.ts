import { beforeAll, describe, expect, it } from "vitest";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { CARS, type CarDef, KASHALOT } from "../src/game/content/cars";
import { validateTrack } from "../src/game/content/validate";
import { loadoutOf, sprintSeconds } from "../src/game/content/upgrades";
import { LAPS, Match } from "../src/game/match";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { offPavement, locate } from "../src/game/sim/track";
import { createCommands } from "../src/game/sim/types";
import { drive, TRACK_KITS, type TrackKit } from "./helpers";

beforeAll(loadPhysics);

const kits = TRACK_KITS.map((k) => [k.name, k] as const);

describe.each(kits)("%s", (_, kit) => {
  const { track } = kit;

  it("проходит проверку: стены, ворота, развилка, полосы", () => {
    expect(validateTrack(track)).toEqual([]);
  });

  it("у развилки есть заряд на длинном или тесном пути", () => {
    expect(track.branches).toHaveLength(1);
    const [branch] = track.branches;
    // Заряд уговаривает ехать там, где дольше или теснее: на самой ветке или на главной дороге рядом с ней.
    expect(track.strips.some((s) => s.path === branch.id || (s.path === "main" && s.from > branch.from && s.to < branch.to))).toBe(true);
  });

  it.each(CARS.map((c) => [c.name, c] as const))("автогонки, у игрока «%s»: все финишируют честно", (_name, car) => {
    for (let seed = 1; seed <= 2; seed++) {
      const front = seed % 2 ? "shotgun" : "rocket";
      const match = new Match(track, seed, { car, loadout: loadoutOf(front, "mine") }, kit.routes);
      drive(match, seed);
      for (const r of match.sim.racers) {
        expect(r.race.finish, `${r.id} не доехал, гонка ${seed}`).not.toBeNull();
        expect(r.race.splits).toHaveLength(1 + LAPS * track.gates.length);
      }
      match.sim.dispose();
    }
  });
});

/** Медиана пяти чистых кругов в одиночку. */
function median({ track, routes }: TrackKit, car: CarDef): number {
  const sim = new Simulation(track, [{ id: "solo", def: car, grid: { at: -14, offset: 0 } }]);
  const [racer] = sim.racers;
  const bot = new Bot(routes, { pace: 0.75, line: 0.8, reaction: 0.1, mistakes: 0, longWay: 0 }, seeded(1));
  const cmd = createCommands();
  while (racer.race.laps.length < 6 && sim.time < 300) {
    bot.drive(racer, sim.racers, cmd);
    sim.step([cmd]);
  }
  const laps = racer.race.laps.slice(1);
  expect(laps).toHaveLength(5);
  expect(laps.reduce((n, l) => n + l.touches + l.returns, 0)).toBe(0);
  sim.dispose();
  return laps.map((l) => l.time).sort((a, b) => a - b)[2];
}

describe("баланс машин", () => {
  it("ни одна не лучшая на всех трассах, разница не больше 5 %", () => {
    const table = TRACK_KITS.map((kit) => CARS.map((car) => median(kit, car)));
    const best = table.map((row) => row.indexOf(Math.min(...row)));
    expect(new Set(best).size).toBeGreaterThan(1);
    // На «Червоних дюнах» три прямые подряд: там разница скоростей видна сильнее, числа в docs/combat-0.5.md.
    TRACK_KITS.forEach(({ track }, i) => expect(Math.max(...table[i]) / Math.min(...table[i])).toBeLessThan(track.relief ? 1.06 : 1.05));
  });

  it("«Кашалот» быстрее всех с места, но дольше всех тормозит и ни на одной трассе не первый", () => {
    const others = CARS.filter((c) => c !== KASHALOT);
    for (const c of others) {
      expect(sprintSeconds(KASHALOT)).toBeLessThan(sprintSeconds(c));
      expect(KASHALOT.brakeDecel).toBeLessThan(c.brakeDecel);
    }
    for (const kit of TRACK_KITS) expect(median(kit, KASHALOT)).toBeGreaterThan(Math.min(...others.map((c) => median(kit, c))));
  });

  it("круг укладывается в 28–45 с", () => {
    for (const kit of TRACK_KITS) {
      const t = median(kit, CARS[0]);
      expect(t).toBeGreaterThan(28);
      expect(t).toBeLessThan(45);
    }
  });
});

describe("грунтовая обочина", () => {
  const { track } = TRACK_KITS.find((k) => k.id === "quarry")!;

  it("есть только в карьере и начинается сразу за асфальтом", () => {
    const p = track.main.at(30);
    const at = (offset: number) => {
      const q = track.main.offsetPoint(30, offset);
      return offPavement(track, locate(track, q.x, q.y), q.x, q.y);
    };
    expect(at(p.paved - 0.5)).toBeLessThan(0);
    expect(at(p.paved + 1)).toBeCloseTo(1, 1);
    const port = TRACK_KITS[0].track;
    const q = port.main.offsetPoint(30, 7);
    expect(offPavement(port, locate(port, q.x, q.y), q.x, q.y)).toBe(-Infinity);
  });

  it("на грунте медленнее, «Буксир» теряет меньше всех", () => {
    const loss = CARS.map((def) => {
      const speed = (offset: number) => {
        const sim = new Simulation(track, [{ id: "a", def, grid: { at: 2, offset } }]);
        const cmd = createCommands();
        // Прямо вдоль края: дороги до шпильки хватает на три с половиной секунды.
        for (let i = 0; i < 3.5 / SIM_DT; i++) sim.step([cmd]);
        const { vx, vy } = sim.racers[0].car;
        sim.dispose();
        return Math.hypot(vx, vy);
      };
      const edge = track.main.at(20).halfWidth - 1.3;
      return speed(edge) / speed(0);
    });
    for (const k of loss) expect(k).toBeLessThan(0.98);
    expect(loss[2]).toBe(Math.max(...loss));
  });
});
