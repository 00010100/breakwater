import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { Gunner } from "../src/game/ai/gunner";
import { seeded } from "../src/game/ai/random";
import { SHERSHEN } from "../src/game/content/cars";
import { type BotFight, botOf, LEVELS, levelOf, RIVALS } from "../src/game/content/rivals";
import { loadoutOf } from "../src/game/content/upgrades";
import { LAPS, Match, STARTER } from "../src/game/match";
import { Fighter } from "../src/game/sim/fighter";
import type { Racer } from "../src/game/sim/racer";
import { loadPhysics } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const kits = TRACK_KITS.map((k) => [k.name, k] as const);

describe("гонки на каждом уровне", () => {
  const cases = LEVELS.flatMap((l) => kits.map(([name, kit]) => [l.name, name, l.id, kit] as const));
  it.each(cases)("%s, %s: боты проходят все ворота и финишируют после игрока", (_, __, level, kit) => {
    const match = new Match(kit.track, 7, STARTER, kit.routes, { level });
    const { sim } = match;
    const rivals = sim.racers.slice(1);
    // Игрок мешается на решётке: гонка не должна от этого ломаться.
    const idle = { ...createCommands(), brake: true };
    while (rivals.some((r) => r.race.finish === null) && sim.time < 200) match.step(idle);
    for (const r of rivals) {
      expect(r.race.laps).toHaveLength(LAPS);
      expect(r.race.splits).toHaveLength(1 + LAPS * kit.track.gates.length);
    }
    sim.dispose();
  });

  it.each(LEVELS.flatMap((l) => [165, 380, 420].map((at) => [l.name, at, l.id] as const)))("%s: объезжают машину, которая встала на метре %i", (_, at, level) => {
    const [kit] = TRACK_KITS;
    const match = new Match(kit.track, at, STARTER, kit.routes, { level, slot: 0 });
    const { sim, player } = match;
    const driver = new Driver(kit.track, SHERSHEN);
    const cmd = createCommands();
    while (!(player.race.lap >= 1 && player.location.progress > at && player.location.progress < 600) && sim.time < 60) {
      driver.drive(player.car, player.location, cmd);
      match.step(cmd);
    }
    const parked = { ...createCommands(), brake: true };
    expect(player.location.progress).toBeGreaterThan(at);
    const rivals = sim.racers.slice(1);
    while (rivals.some((r) => r.race.finish === null) && sim.time < 200) match.step(parked);
    for (const r of rivals) expect(r.race.finish).toBeLessThan(130);
    sim.dispose();
  });
});

describe("шанс атаки", () => {
  /** Сколько окон из count бот использует. В каждом цель видна seconds секунд. */
  const used = (attack: number, count: number, seconds: number, gap: number) => {
    const fight: BotFight = { front: "rocket", trap: "oil", aim: 0.2, straightOnly: false, reserve: 0, tail: 1, recharge: -1, notice: 1, attack };
    const gunner = new Gunner(fight, seeded(5));
    const target = { fighter: new Fighter(loadoutOf("rocket", "oil"), 100) } as Racer;
    const self = { fighter: new Fighter(loadoutOf("rocket", "oil"), 100), canFight: true, aim: null as Racer["aim"], prize: null };
    const out = createCommands();
    let shots = 0;
    for (let i = 0; i < count; i++) {
      let fired = false;
      for (let t = 0; t < 60 * (seconds + gap); t++) {
        self.aim = t < 60 * seconds ? { target, heading: 0, climb: 0, distance: 20 } : null;
        gunner.watch(self as Racer, 1 / 60);
        out.fire = false;
        if (t % 6 === 0) gunner.think(self as Racer, 0.1, [], 0, 0, false, null, out);
        fired ||= out.fire;
      }
      shots += fired ? 1 : 0;
    }
    return shots / count;
  };

  it.each(LEVELS.map((l) => [l.name, l.fight.attack!] as const))("%s: бросок один на окно, доля выстрелов %f", (_, attack) => {
    // Окно длинное: если бы бросок повторялся, стреляли бы почти всегда.
    expect(used(attack, 600, 4, 3)).toBeCloseTo(attack, 1);
  });

  it("цель пропала меньше чем на 0,5 с: это то же окно", () => {
    const share = used(0.5, 200, 1, 0.3);
    expect([0, 1]).toContain(Math.round(share));
    expect(Math.min(share, 1 - share)).toBeLessThan(0.02);
  });

  it("реакция и доля атак из задания, неизвестный уровень — средний", () => {
    expect(LEVELS.map((l) => l.skill.reaction)).toEqual([0.5, 0.3, 0.17]);
    expect(LEVELS.map((l) => l.fight.attack)).toEqual([0.5, 0.75, 0.9]);
    expect(levelOf("???").id).toBe("normal");
  });

  it("машины у всех уровней одинаковые", () => {
    for (const rival of RIVALS) for (const { id } of LEVELS) expect(Object.keys(botOf(rival, id, "terminal-07").skill)).not.toContain("speed");
    const speeds = LEVELS.map(({ id }) => new Match(TRACK_KITS[0].track, 1, STARTER, TRACK_KITS[0].routes, { level: id }).sim.racers.map((r) => r.def));
    expect(speeds[0]).toEqual(speeds[2]);
    expect(speeds[0][3]).toEqual(SHERSHEN);
  });
});
