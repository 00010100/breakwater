import { beforeAll, describe, expect, it } from "vitest";
import { carOf } from "../src/game/content/cars";
import { botOf, LEVELS, RIVALS } from "../src/game/content/rivals";
import { Match, STARTER } from "../src/game/match";
import { loadPhysics } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { referenceLap, soloLaps } from "../tools/bench";
import { TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const kits = TRACK_KITS.map((k) => [k.name, k] as const);

describe("темп уровней", () => {
  const cases = kits.flatMap(([name, kit]) => RIVALS.map((r) => [name, r.name, kit, r] as const));
  it.each(cases)("%s, %s: чистый круг в вилке каждого уровня", (_, __, kit, rival) => {
    const def = carOf(rival.car);
    const ideal = referenceLap(kit, def);
    const laps = LEVELS.map(({ id, slower: [from, to] }) => {
      const { skill } = botOf(rival, id, kit.id);
      const lap = soloLaps(kit, def, skill.pace, skill.line)[1];
      expect(lap / ideal - 1).toBeGreaterThanOrEqual(from);
      expect(lap / ideal - 1).toBeLessThanOrEqual(to);
      return lap;
    });
    expect(laps).toEqual([...laps].sort((a, b) => b - a));
  });
});

describe("без ввода", () => {
  const cases = kits.flatMap(([name, kit]) => LEVELS.map((l) => [name, l.name, kit, l.id] as const));
  it.each(cases)("%s, %s: ни одной победы с любого места решётки", (_, __, kit, level) => {
    for (const slot of [0, 1, 2, 3]) {
      const match = new Match(kit.track, 40 + slot, STARTER, kit.routes, { level, slot });
      const { sim, player } = match;
      const idle = createCommands();
      // Как только кто-то финишировал, победитель известен.
      while (sim.racers.every((r) => r.race.finish === null) && sim.time < 200) match.step(idle);
      expect(player.race.finish).toBeNull();
      // Машина едет, а не стоит, и ворота проходит только по порядку.
      expect(player.distance).toBeGreaterThan(kit.track.main.length / 2);
      const done = player.race.splits.length - 1;
      expect((player.race.lap - 1) * kit.track.gates.length + ((player.race.nextGate || kit.track.gates.length) - 1)).toBe(done);
      sim.dispose();
    }
  });
});
