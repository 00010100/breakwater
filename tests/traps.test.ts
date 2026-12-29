import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { seeded } from "../src/game/ai/random";
import { SHERSHEN } from "../src/game/content/cars";
import { COMBAT, type RearDef, ROCKET, TRAPS } from "../src/game/content/weapons";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { locate, MAIN, pathOf } from "../src/game/sim/track";
import { layTrap, narrowest, type Trap } from "../src/game/sim/traps";
import { createCommands } from "../src/game/sim/types";
import { track } from "./helpers";

beforeAll(loadPhysics);

const { oil, mine } = TRAPS;
const { width } = COMBAT.passage;
let nextId = 1;

/** Бросить ловушку в точку пути. Возвращает всё, что теперь лежит на дороге. */
function lay(traps: Trap[], def: RearDef, path: string, s: number, offset: number): Trap[] {
  const at = pathOf(track, path).offsetPoint(s, offset);
  const drop = { id: nextId++, def, owner: "x", carWidth: SHERSHEN.width, ...at };
  const { trap, removed } = layTrap(track, traps, drop);
  for (const t of traps) t.age += 0.1;
  return [...traps.filter((t) => !removed.includes(t)), trap];
}

describe("проезд между ловушками", () => {
  it("одиночная мина на узкой ветке сдвигается к краю и оставляет проезд", () => {
    // Самое узкое место трассы: короткая ветка, 9 м.
    const [trap] = lay([], mine, MAIN, 430, 0);
    expect(track.main.at(430).halfWidth).toBeCloseTo(4.5, 1);
    const { offset } = locate(track, trap.x, trap.y);
    expect(Math.abs(offset)).toBeGreaterThan(0.5);
    expect(narrowest(track, [trap])).toBeGreaterThanOrEqual(width);
  });

  it("на широкой дороге ловушка остаётся там, где её бросили", () => {
    for (const [def, offset] of [
      [mine, 2],
      [oil, -4],
    ] as const) {
      const [trap] = lay([], def, MAIN, 60, offset);
      expect(locate(track, trap.x, trap.y).offset).toBeCloseTo(offset, 1);
    }
  });

  it("ловушка не падает за борт", () => {
    for (const side of [-1, 1]) {
      const [trap] = lay([], oil, MAIN, 60, side * 12);
      const { offset } = locate(track, trap.x, trap.y);
      expect(Math.sign(offset)).toBe(side);
      expect(Math.abs(offset) + oil.width / 2).toBeLessThan(track.main.at(60).halfWidth);
    }
  });

  it.each([
    ["короткая ветка", MAIN, 380, 470],
    ["длинная ветка", "long", 0, 150],
    ["развилка и слияние", MAIN, 340, 520],
    ["вся трасса", MAIN, 0, 700],
  ])("%s: сколько ни бросай, прямой проезд шире машины остаётся", (_, path, from, to) => {
    const random = seeded(from + to);
    let traps: Trap[] = [];
    let dropped = 0;
    for (let i = 0; i < 250; i++) {
      const def = random() < 0.5 ? oil : mine;
      const s = from + random() * (to - from);
      const before = traps.length;
      traps = lay(traps, def, path, s, (random() - 0.5) * 14);
      dropped += before + 1 - traps.length;
      expect(narrowest(track, traps)).toBeGreaterThanOrEqual(width);
      // Живых ловушек на трассе не больше, чем могут бросить четыре машины.
      if (traps.length > 8) traps.shift();
    }
    expect(dropped).toBeLessThan(250);
  });

  it("по этому проезду действительно можно проехать целым", () => {
    // Три соперника заминировали самое узкое место, машина идёт по свободной стороне.
    const sim = new Simulation(track, [
      {
        id: "me",
        def: SHERSHEN,
        grid: { at: 360, offset: 0 },
        loadout: { front: ROCKET, rear: oil },
      },
    ]);
    let traps: Trap[] = [];
    for (const [s, offset] of [
      [412, 0.4],
      [425, -1],
      [434, 1.5],
    ]) {
      traps = lay(traps, mine, MAIN, s, offset);
    }
    expect(traps.length).toBeGreaterThanOrEqual(2);
    for (const t of traps) t.age = 1;
    sim.arsenal.traps = traps;
    const side = -Math.sign(locate(track, traps[0].x, traps[0].y).offset);
    const line = (_: string, s: number) => (s > 385 && s < 450 ? side * 3 : 0);
    const driver = new Driver(track, SHERSHEN, { line, pace: 0.6 });
    const cmd = createCommands();
    const [racer] = sim.racers;
    while (racer.location.progress < 460 && sim.time < 20) {
      driver.drive(racer.car, racer.location, cmd);
      sim.step([cmd]);
    }
    expect(racer.location.progress).toBeGreaterThan(459);
    expect(racer.fighter.armour).toBe(100);
  });
});
