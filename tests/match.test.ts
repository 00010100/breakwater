import { beforeAll, describe, expect, it } from "vitest";
import { BUKSYR, SHERSHEN } from "../src/game/content/cars";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { loadoutOf } from "../src/game/content/upgrades";
import { COUNTDOWN_SECONDS, Match } from "../src/game/match";
import { FixedStepLoop } from "../src/game/sim/loop";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { PILOT, PILOT_FIGHT } from "../tools/journal";
import { AutoRace, Battle, flying, track } from "./helpers";

beforeAll(loadPhysics);

const gas = createCommands();
/** Всё, что видно снаружи: машины, круги, места, время. */
const snapshot = ({ sim }: Match) => ({
  tick: sim.tick,
  order: sim.order.map((r) => r.id),
  racers: sim.racers.map((r) => ({
    id: r.id,
    car: { ...r.car },
    race: structuredClone(r.race),
    distance: r.distance,
    ghost: r.ghost,
    fighter: { ...r.fighter, cooldown: { ...r.fighter.cooldown } },
    target: r.aim?.target.id ?? null,
  })),
  rockets: sim.arsenal.rockets.map((r) => ({ ...r, owner: r.owner.id, homing: r.homing?.id ?? null })),
  traps: sim.arsenal.traps.map((t) => ({ ...t })),
  events: structuredClone(sim.events),
});

describe("старт", () => {
  it("на отсчёте машины стоят, после него трогаются все", () => {
    const match = new Match(track, 1);
    const before = snapshot(match).racers.map((r) => r.car);
    for (let i = 0; i < COUNTDOWN_SECONDS * 60; i++) match.step({ ...gas, steer: 1 });
    expect(match.sim.countdown).toBe(0);
    expect(match.sim.racers.map((r) => r.car)).toEqual(before);
    expect(match.player.race.time).toBe(0);
    for (let i = 0; i < 90; i++) match.step(gas);
    for (const r of match.sim.racers) expect(r.car.vx).toBeGreaterThan(5);
  });

  it("игрок стартует последним, соперники каждый раз в разном порядке", () => {
    const orders = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      const { sim, player } = new Match(track, seed);
      expect(sim.placeOf(player)).toBe(4);
      orders.add(sim.order.map((r) => r.id).join());
    }
    expect(orders.size).toBeGreaterThan(2);
  });
});

describe("финиш", () => {
  it("место игрока фиксируется сразу и больше не меняется, машина через секунду исчезает", () => {
    const race = new AutoRace(4);
    const { match } = race;
    race.run(() => match.player.race.finish !== null);
    const { finish } = match.player.race;
    const place = match.sim.placeOf(match.player);
    expect(match.player.events.some((e) => e.type === "finish")).toBe(true);
    expect(match.player).toMatchObject({ solid: false, gone: false, canFight: false });
    for (let i = 0; i < 60 * 20; i++) {
      race.step();
      expect(match.sim.placeOf(match.player)).toBe(place);
    }
    expect(match.player.race.finish).toBe(finish);
    expect(match.player.race.laps).toHaveLength(3);
    expect(match.player.gone).toBe(true);
    expect(Math.hypot(match.player.car.vx, match.player.car.vy)).toBeLessThan(0.5);
  });

  it("финишировавшие не мешают последнему: ни столкновений, ни прицела, ни ракет", () => {
    const match = new Match(track, 3);
    const { sim, player } = match;
    const [, first, second] = sim.racers;
    const idle = createCommands();
    while (sim.countdown > 0) match.step(idle);
    for (let i = 0; i < 120; i++) match.step(idle);
    // Соперник финишировал прямо перед носом у игрока.
    first.race.finish = first.race.time;
    sim.arsenal.rockets.push(flying(first));
    match.step(idle);
    expect(sim.arsenal.rockets.filter((r) => r.owner === first)).toEqual([]);
    expect(sim.events).toContainEqual(expect.objectContaining({ type: "blast", by: first.id, hit: false }));
    for (const r of sim.racers) {
      expect(r.aim?.target).not.toBe(first);
      expect(r.mark).not.toBe(first);
    }
    expect(player.solid && second.solid).toBe(true);
    const time = first.race.finish;
    for (let i = 0; i < 90; i++) match.step({ ...idle, fire: true, trap: true, boost: true });
    expect(first.race.finish).toBe(time);
    expect(first.gone).toBe(true);
    expect(first.events).toEqual([]);
  });

  it("последний узнаёт, что остался один, и может доехать", () => {
    const race = new AutoRace(7);
    const { match } = race;
    race.run(() => match.last || match.player.race.finish !== null, 200);
    for (const r of match.sim.racers.slice(1)) r.race.finish ??= r.race.time;
    if (match.player.race.finish !== null) return expect(match.last).toBe(false);
    expect(match.last).toBe(true);
    expect(match.sim.placeOf(match.player)).toBe(4);
    race.run(() => match.player.race.finish !== null, 260);
    expect(match.sim.placeOf(match.player)).toBe(4);
    expect(match.last).toBe(false);
  });
});

describe("реванш", () => {
  it("посреди гонки даёт чистый старт: заезд совпадает с новым до последнего знака", () => {
    const old = new AutoRace(3).run(() => false, 50);
    // Бой в разгаре: на трассе что-то лежит, броня и заряды потрачены.
    const hurt = () => old.racers.some((r) => r.fighter.armour < r.fighter.maxArmour);
    old.run(() => old.match.sim.arsenal.traps.length > 1 && hurt());
    expect(hurt()).toBe(true);
    old.match.restart(9);
    const fresh = new Match(track, 9);
    expect(snapshot(old.match)).toEqual(snapshot(fresh));
    for (let i = 0; i < 60 * 40; i++) {
      const cmd = {
        steer: Math.sin(i / 40),
        brake: i % 90 < 10,
        reset: i === 1500,
        fire: i % 200 === 0,
        trap: i % 330 === 0,
        boost: i % 410 === 0,
        dump: i % 1310 === 0,
      };
      old.match.step(cmd);
      fresh.step(cmd);
    }
    expect(snapshot(old.match)).toEqual(snapshot(fresh));
  });

  it("после финиша обнуляет круги, места и отсчёт, трасса остаётся та же", () => {
    const race = new AutoRace(2);
    race.run(() => race.finished);
    const { match } = race;
    const { track: before } = match.sim;
    match.restart();
    expect(match.sim.track).toBe(before);
    expect(match.sim.countdown).toBeCloseTo(COUNTDOWN_SECONDS, 6);
    expect(match.sim.placeOf(match.player)).toBe(4);
    expect(match.sim.arsenal.rockets).toEqual([]);
    expect(match.sim.arsenal.traps).toEqual([]);
    for (const { race: r, car, ghost, fighter } of match.sim.racers) {
      expect(fighter).toMatchObject({ energy: 2, armour: fighter.maxArmour, breach: 0, immune: 0, slide: 0 });
      expect(fighter.cooldown).toEqual({ front: 0, rear: 0 });
      expect(r).toMatchObject({ lap: 0, laps: [], splits: [], finish: null, best: null, time: 0 });
      expect([car.vx, car.vy, ghost]).toEqual([0, 0, false]);
    }
  });
});

describe("выбор машины и оружия", () => {
  it("действует со следующего заезда, текущий не трогает", () => {
    const match = new Match(track, 1);
    const setup = () => [match.player.def.id, match.player.fighter.loadout.front.kind, match.player.fighter.loadout.rear.kind];
    expect(setup()).toEqual(["shershen", "rocket", "oil"]);
    for (let i = 0; i < COUNTDOWN_SECONDS * 60 + 30; i++) match.step(gas);
    match.equip({ car: BUKSYR, loadout: loadoutOf("shotgun", "mine") });
    expect(setup()).toEqual(["shershen", "rocket", "oil"]);
    match.restart();
    expect(setup()).toEqual(["buksyr", "shotgun", "mine"]);
    expect(match.player.fighter.maxArmour).toBe(BUKSYR.armour);
  });
});

describe("фиксированный шаг", () => {
  it("вся гонка с оружием одинакова при 30, 60 и 120 кадрах в секунду", () => {
    const run = (fps: number) => {
      const race = new Battle(5, "mine");
      const loop = new FixedStepLoop(() => {
        if (race.match.sim.tick < 60 * 110) race.step();
      });
      for (let i = 0; i < fps * 111; i++) loop.advance(1 / fps);
      return snapshot(race.match);
    };
    const base = run(60);
    expect(base.tick).toBe(6600);
    expect(base.racers[0].race.finish).not.toBeNull();
    expect(run(30)).toEqual(base);
    expect(run(120)).toEqual(base);
  });
});

describe("столкновения машин", () => {
  const pair = (gap: number, offset = 0) =>
    new Simulation(track, [
      { id: "front", def: SHERSHEN, grid: { at: 40 + gap, offset } },
      { id: "back", def: SHERSHEN, grid: { at: 40, offset: 0 } },
    ]);
  const stop = { ...createCommands(), brake: true };
  const between = ({ racers: [a, b] }: Simulation) =>
    Math.hypot(a.car.x - b.car.x, a.car.y - b.car.y);

  it("удар сзади толкает переднюю машину, кузова не проходят друг через друга", () => {
    const sim = pair(20);
    let bumps = 0;
    let closest = Infinity;
    for (let i = 0; i < 240; i++) {
      sim.step([stop, gas]);
      closest = Math.min(closest, between(sim));
      bumps += sim.racers[0].events.filter((e) => e.type === "bump").length;
    }
    expect(bumps).toBeGreaterThan(0);
    expect(closest).toBeGreaterThan(SHERSHEN.length - 0.3);
    expect(sim.racers[0].location.s).toBeGreaterThan(61);
    // Касание соперника не считается касанием стены.
    expect(sim.racers.map((r) => r.race.touches)).toEqual([0, 0]);
  });

  it("после возврата машина прозрачна, пока рядом кто-то есть, потом снова твёрдая", () => {
    const sim = pair(8);
    sim.step([{ ...stop, reset: true }, stop]);
    const [front] = sim.racers;
    expect(front.ghost).toBe(true);
    let through = false;
    for (let i = 0; i < 90; i++) {
      sim.step([stop, gas]);
      through ||= between(sim) < 1.5;
    }
    expect(through).toBe(true);
    for (let i = 0; i < 60; i++) sim.step([stop, gas]);
    expect(front.ghost).toBe(false);
  });
});

describe("бой при разной частоте кадров", () => {
  it("гонка с ракетами, ловушками и ящиками одинакова при 30, 60 и 120 кадрах в секунду", () => {
    const run = (fps: number) => {
      const match = new Match(track, 11);
      const { sim, player } = match;
      const pilot = new Bot(match.routes, PILOT, seeded(12), PILOT_FIGHT);
      const press = createCommands();
      const seen = { fired: 0, picked: 0, laid: 0 };
      const loop = new FixedStepLoop(() => {
        if (sim.tick >= 60 * 45) return;
        if (sim.countdown === 0) pilot.drive(player, sim.racers, press, sim.field);
        match.step(press);
        for (const { type } of sim.events) {
          if (type === "launch") seen.fired += 1;
          if (type === "drop") seen.laid += 1;
          if (type === "crate") seen.picked += 1;
        }
      });
      for (let i = 0; i < fps * 46; i++) loop.advance(1 / fps);
      expect(sim.tick).toBe(60 * 45);
      const cars = sim.racers.map(({ car, race, fighter }) => ({ ...car, laps: race.laps, armour: fighter.armour, charge: fighter.charge, item: fighter.item }));
      sim.dispose();
      return { cars, seen };
    };
    const base = run(60);
    for (const count of Object.values(base.seen)) expect(count).toBeGreaterThan(2);
    expect(run(30)).toEqual(base);
    expect(run(120)).toEqual(base);
  });
});
