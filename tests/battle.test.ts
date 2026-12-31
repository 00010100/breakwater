import { beforeAll, describe, expect, it } from "vitest";
import { Driver } from "../src/game/ai/driver";
import { SHERSHEN } from "../src/game/content/cars";
import { COMBAT, ROCKET, type TrapId, TRAPS } from "../src/game/content/weapons";
import { LAPS } from "../src/game/match";
import type { Racer } from "../src/game/sim/racer";
import { loadPhysics, SIM_DT, Simulation } from "../src/game/sim/sim";
import { narrowest } from "../src/game/sim/traps";
import { type Cause, createCommands, landed } from "../src/game/sim/types";
import { Battle, track } from "./helpers";

beforeAll(loadPhysics);

const speedOf = (r: Racer) => Math.hypot(r.car.vx, r.car.vy);

/** Что бой сделал с машиной за гонку. */
interface Breach {
  at: number;
  place: number;
  final: number;
  /** Сколько секунд до прежней скорости или до 20 м/с. */
  recovery: number;
}

describe("20 гонок с оружием", () => {
  const races = Array.from({ length: 20 }, (_, i) => [i + 1, i % 2 ? "mine" : "oil"] as const);
  const breaches: Breach[] = [];
  const warnings: number[] = [];
  const places: number[] = [];
  const hits: Record<Cause, number> = { rocket: 0, shotgun: 0, mine: 0, oil: 0, impulse: 0, interceptor: 0, emp: 0 };
  let shots = 0;

  it.each(races)("гонка %i, у игрока %s: все финишируют честно и на ходу", (seed, trap) => {
    const race = new Battle(seed, trap as TrapId);
    const { sim, player } = race.match;
    const { racers } = race;
    const still = racers.map(() => 0);
    let longest = 0;
    const used = racers.map(() => 0);
    const strips = racers.map(() => 0);
    const lastBreach = racers.map(() => -Infinity);
    /** Сколько секунд цель i видит, что в неё готов стрелять j. */
    const warned = racers.map(() => racers.map(() => 0));
    const looting = racers.map(() => false);
    const open: (Breach & { racer: Racer; speed: number })[] = [];

    while (!race.finished && sim.time < 180) {
      race.step();
      if (sim.countdown > 0) continue;
      racers.forEach((r, i) => {
        const slow = speedOf(r) < 3 && r.race.time > 1.5 && r.race.finish === null;
        still[i] = slow ? still[i] + SIM_DT : 0;
        longest = Math.max(longest, still[i]);
        for (const e of r.events) {
          if (e.type === "strip") strips[i] += 1;
          if (e.type === "hurt" && landed(e.result)) hits[e.cause] += 1;
          if (e.type !== "hurt" || e.result !== "breach") continue;
          // Пробои не идут серией: между ними есть время вернуться в темп.
          expect(sim.time - lastBreach[i]).toBeGreaterThan(COMBAT.breach.immunity);
          lastBreach[i] = sim.time;
          const place = sim.placeOf(r);
          open.push({ racer: r, at: r.race.time, place, final: 0, recovery: Infinity, speed: 20 });
        }
      });
      for (const b of open) {
        const since = b.racer.race.time - b.at;
        if (b.recovery === Infinity && speedOf(b.racer) >= b.speed) b.recovery = since;
      }
      for (const e of sim.events) {
        if (e.type === "drop") {
          used[racers.findIndex((r) => r.id === e.by)] += 1;
          expect(narrowest(track, sim.arsenal.traps)).toBeGreaterThanOrEqual(COMBAT.passage.width);
        }
        if (e.type !== "launch") continue;
        const from = racers.findIndex((r) => r.id === e.by);
        used[from] += 1;
        shots += 1;
        // Соперник стреляет только после предупреждения.
        // Выстрел по ящику никому не грозит, предупреждать некого.
        if (racers[from] !== player && !looting[from]) warnings.push(Math.max(...warned.map((w) => w[from])));
      }
      racers.forEach(({ prize, aim }, j) => (looting[j] = prize !== null && (!aim || prize.distance < aim.distance)));
      racers.forEach((shooter, j) => {
        const ready = shooter.canFight && shooter.fighter.denial("front") === null;
        racers.forEach((target, i) => {
          const seen = ready && shooter.aim?.target === target;
          warned[i][j] = seen ? warned[i][j] + SIM_DT : 0;
        });
      });
    }

    expect(race.finished).toBe(true);
    expect(longest).toBeLessThan(3);
    racers.forEach((r, i) => {
      expect(r.race.laps).toHaveLength(LAPS);
      expect(r.race.splits).toHaveLength(1 + LAPS * track.gates.length);
      expect(r.race.finish!).toBeLessThan(125);
      // Бесконечных зарядов нет ни у кого: старт, таймер и полосы.
      const income = COMBAT.energy.start + sim.time / COMBAT.energy.rechargeSeconds + strips[i];
      expect(used[i]).toBeLessThanOrEqual(income);
    });
    for (const b of open) breaches.push({ ...b, final: sim.placeOf(b.racer) });
    places.push(sim.placeOf(player));
  });

  it("всё оружие стреляет и попадает", () => {
    expect(shots).toBeGreaterThan(200);
    expect(hits.rocket).toBeGreaterThan(60);
    expect(hits.shotgun).toBeGreaterThan(12);
    expect(hits.mine).toBeGreaterThan(40);
    expect(hits.oil).toBeGreaterThan(40);
  });

  it("перед ракетой соперника цель видит предупреждение хотя бы 0,4 с", () => {
    expect(warnings.length).toBeGreaterThan(50);
    expect(Math.min(...warnings)).toBeGreaterThan(0.4);
  });

  it("после пробоя машина возвращается в темп, и гонка ещё не проиграна", () => {
    expect(breaches.length).toBeGreaterThan(30);
    const recovery = breaches.map((b) => b.recovery).sort((a, b) => a - b);
    // Половина снова едет 72 км/ч не позже чем через 4 секунды.
    expect(recovery[Math.floor(recovery.length / 2)]).toBeLessThan(4);
    const kept = breaches.filter((b) => b.final <= b.place).length;
    expect(kept / breaches.length).toBeGreaterThan(0.35);
  });

  it("игрок со средним умением приезжает на разных местах", () => {
    expect(new Set(places).size).toBeGreaterThanOrEqual(3);
    expect(Math.min(...places)).toBeLessThanOrEqual(2);
  });
});

describe("защита", () => {
  /**
   * Ведущий едет спокойно, второй быстрее и догоняет. На S-повороте ведущий
   * бросает ловушку. Возвращает отрыв каждые полсекунды после этого места.
   */
  const chase = (trap: TrapId | null, behind: number, armour: number) => {
    const sim = new Simulation(
      track,
      [-8, -8 - behind].map((at, i) => ({
        id: ["leader", "chaser"][i],
        def: SHERSHEN,
        grid: { at, offset: 0 },
        loadout: { front: ROCKET, rear: TRAPS[trap ?? "oil"] },
      })),
    );
    const [leader, chaser] = sim.racers;
    chaser.fighter.armour = armour;
    const drivers = [0.8, 0.85].map((pace) => new Driver(track, SHERSHEN, { pace }));
    const commands = [createCommands(), createCommands()];
    const gaps: number[] = [];
    let since = -1;
    while (since < 60 * 4) {
      drivers.forEach((d, i) => d.drive(sim.racers[i].car, sim.racers[i].location, commands[i]));
      if (since < 0 && leader.location.progress > 235 && leader.race.lap === 1) since = 0;
      commands[0].trap = trap !== null && since === 0;
      sim.step(commands);
      if (since >= 0) since += 1;
      if (since > 0 && since % 30 === 0) gaps.push(leader.distance - chaser.distance);
    }
    return gaps;
  };

  /** Сколько метров выиграл ведущий через четыре секунды. */
  const won = (trap: TrapId, behind: number, armour = 100) => {
    const free = chase(null, behind, armour);
    expect(free[0]).toBeGreaterThan(SHERSHEN.length);
    return chase(trap, behind, armour)[7] - free[7];
  };

  it("масло в повороте сбрасывает преследователя с хвоста", () => {
    expect(won("oil", 9)).toBeGreaterThan(1.5);
  });

  it("мина чуть притормаживает целого преследователя и надолго отбрасывает побитого", () => {
    expect(won("mine", 22)).toBeGreaterThan(0.2);
    expect(won("mine", 22, 40)).toBeGreaterThan(8);
  });
});
