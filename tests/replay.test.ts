import { beforeAll, describe, expect, it } from "vitest";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { BUKSYR, SHERSHEN, SKAT } from "../src/game/content/cars";
import { DRIFT_SPOTS } from "../src/game/content/driftSpots";
import { AUTOPILOT } from "../src/game/content/rivals";
import { loadoutOf } from "../src/game/content/upgrades";
import { Match, STARTER } from "../src/game/match";
import { loadPhysics, SIM_DT } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { Trial } from "../src/game/trial";
import { Ghost } from "../src/online/ghost";
import { fromBase64, InputReader, InputTape, roundSteer, toBase64 } from "../src/online/inputs";
import { replayRace, replayTrial } from "../src/online/replay";
import { rulesOf, SIM_VERSION } from "../src/online/rules";
import { TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

/** Проехать испытание автопилотом и записать нажатия. Руль плавный, как у пальца на экране. */
function rideTrial(kit: (typeof TRACK_KITS)[number], car = SHERSHEN) {
  const trial = new Trial(kit.track, car);
  const bot = new Bot(kit.routes, AUTOPILOT, seeded(3));
  const tape = new InputTape();
  const cmd = createCommands();
  const path: { x: number; y: number }[] = [];
  while (trial.player.race.finish === null && trial.sim.time < 200) {
    if (trial.sim.countdown === 0) bot.drive(trial.player, trial.sim.racers, cmd);
    tape.push(cmd);
    trial.step(cmd);
    if (trial.player.race.time > 0) path.push({ x: trial.player.car.x, y: trial.player.car.y });
  }
  return { race: trial.player.race, inputs: tape.encode(), ticks: tape.ticks, path };
}

describe("запись нажатий", () => {
  it("читается такт в такт", () => {
    const random = seeded(5);
    const tape = new InputTape();
    const sent = Array.from({ length: 4000 }, (_, i) => {
      const hold = i % 400 < 300;
      return { steer: hold ? 1 : random() * 2.4 - 1.2, brake: i % 97 < 9, reset: i % 1013 === 0, fire: random() < 0.01, trap: random() < 0.01, boost: random() < 0.01, dump: random() < 0.002 };
    });
    for (const c of sent) tape.push(c);
    const reader = new InputReader(fromBase64(toBase64(tape.encode())));
    for (const c of sent) expect(reader.next()).toEqual({ ...c, steer: roundSteer(c.steer) });
    expect(reader.next()).toBeNull();
  });

  it("полный руль и прямо не меняются от округления", () => {
    expect([-1, 0, 1].map(roundSteer)).toEqual([-1, 0, 1]);
    expect(Object.is(roundSteer(-0.001), 0)).toBe(true);
    expect(roundSteer(7)).toBe(1);
  });

  it("испорченная запись не читается", () => {
    const read = (...bytes: number[]) => () => {
      const r = new InputReader(Uint8Array.from(bytes));
      while (r.next());
    };
    expect(read(0, 0)).toThrow();
    expect(read(0, 0, 0)).toThrow();
    expect(read(0x80, 0, 1)).toThrow();
    expect(read(0, 64, 1)).toThrow();
    expect(read(0, 0, 0x80, 0x80, 0x80, 1)).toThrow();
    // Час одного и того же: столько заезд не длится.
    expect(read(0, 0, 0xff, 0xff, 0x7f)).toThrow();
  });
});

describe("повтор испытания", () => {
  it.each(TRACK_KITS.map((k) => [k.name, k] as const))("%s: то же время до последнего знака, призрак едет тем же путём", (_, kit) => {
    const { race, inputs, path } = rideTrial(kit);
    const run = replayTrial(kit, SHERSHEN, inputs)!;
    expect(run.finish).toBe(race.finish);
    expect(run.best).toBe(race.best);
    expect(run.splits).toEqual(race.splits);
    expect(inputs.length).toBeLessThan(20_000);

    const ghost = new Ghost(run.ghost);
    expect(ghost.seconds).toBeGreaterThan(race.finish! - 0.1);
    let worst = 0;
    path.forEach((p, i) => {
      const g = ghost.at((i + 1) * SIM_DT);
      if (g) worst = Math.max(worst, Math.hypot(g.x - p.x, g.y - p.y));
    });
    expect(worst).toBeLessThan(0.15);
    expect(ghost.at(ghost.seconds + 1)).toBeNull();
  });

  it("чужая машина или оборванная запись дают другой ответ", () => {
    const [kit] = TRACK_KITS;
    const { race, inputs } = rideTrial(kit);
    expect(replayTrial(kit, SHERSHEN, inputs.slice(0, inputs.length - 300))).toBeNull();
    expect(replayTrial(kit, SKAT, inputs)?.finish).not.toBe(race.finish);
  });

  it("физика та же, что в этой версии правил", () => {
    // Если времена изменились, это другая физика: подними SIM_VERSION в
    // src/online/rules.ts и запиши сюда новые числа.
    expect(SIM_VERSION).toBe(4);
    const ends = TRACK_KITS.map((kit, i) => {
      const trial = new Trial(kit.track, [SHERSHEN, SKAT, BUKSYR][i % 3]);
      const random = seeded(i);
      const cmd = createCommands();
      // Водитель без глаз: поворачивает и тормозит наугад, бьётся о стены и возвращается.
      for (let t = 0; t < 2400; t++) {
        if (t % 25 === 0) Object.assign(cmd, { steer: roundSteer(random() * 2 - 1), brake: random() < 0.15 });
        trial.step(cmd);
      }
      return trial.player.distance;
    });
    expect(ends).toEqual([193.82280512426587, 148.92083724451197, 147.66269794741652, 237.45928517671405, 160.260854835053, 192.79419002625093]);
  });

  it("версия условий меняется от дороги и деталей, но не от вида", () => {
    const { def } = TRACK_KITS[0].track;
    const base = rulesOf(def, SHERSHEN);
    expect(rulesOf({ ...def, props: [], name: "Інша" }, { ...SHERSHEN, name: "Жук" })).toBe(base);
    expect(rulesOf({ ...def, gates: def.gates.slice(1) }, SHERSHEN)).not.toBe(base);
    expect(rulesOf(def, { ...SHERSHEN, grip: SHERSHEN.grip * 1.04 })).not.toBe(base);
    expect(rulesOf(TRACK_KITS[1].track.def, SHERSHEN)).not.toBe(base);
  });
});

describe("повтор гонки с ботами", () => {
  it.each(TRACK_KITS.map((k, i) => [k.name, k, i] as const))("%s: то же место, время и порядок всех машин", (_, kit, i) => {
    const setup = i === 0 ? STARTER : { car: SKAT, loadout: loadoutOf("shotgun", "mine") };
    const match = new Match(kit.track, 1, setup, kit.routes);
    // Игра собирает заезд один раз и перезапускает его: повтор начинает с чистого листа.
    match.restart(77 + i);
    const tape = new InputTape();
    const bot = new Bot(kit.routes, { ...AUTOPILOT, pace: 0.62 }, seeded(i), {
      front: setup.loadout.front.kind, trap: setup.loadout.rear.kind, aim: 0.3, straightOnly: false, reserve: 0, tail: 0.5, recharge: 0, notice: 0.9,
    });
    const cmd = createCommands();
    const { sim, player } = match;
    let place = 0;
    while (sim.time < 240 && sim.racers.some((r) => r.race.finish === null)) {
      if (player.race.finish === null) {
        if (sim.countdown === 0) bot.drive(match.player, sim.racers, cmd, sim.field);
        tape.push(cmd);
      } else place ||= sim.placeOf(match.player);
      match.step(cmd);
    }
    const run = replayRace(kit, 77 + i, setup, tape.encode())!;
    expect(run).toMatchObject({ place: place || sim.placeOf(player), finish: player.race.finish, best: player.race.best });
    expect(run.order).toEqual(sim.order.map((r) => r.id));
  });

  it("гонку с дрифтом повтор без него не воспроизводит", () => {
    const [kit] = TRACK_KITS;
    const match = new Match(kit.track, 5, STARTER, kit.routes, { drift: true });
    const tape = new InputTape();
    const bot = new Bot(kit.routes, { ...AUTOPILOT, pace: 0.8, drift: DRIFT_SPOTS["terminal-07"] }, seeded(5));
    const cmd = createCommands();
    const { sim, player } = match;
    let boosts = 0;
    while (sim.time < 240 && player.race.finish === null) {
      if (sim.countdown === 0) bot.drive(player, sim.racers, cmd, sim.field);
      tape.push(cmd);
      match.step(cmd);
      if (player.drift.boost > 0) boosts += 1;
    }
    expect(boosts).toBeGreaterThan(60);
    const { finish } = player.race;
    expect(replayRace(kit, 5, STARTER, tape.encode(), undefined, false, true)?.finish).toBe(finish);
    expect(replayRace(kit, 5, STARTER, tape.encode())?.finish).not.toBe(finish);
  });
});
