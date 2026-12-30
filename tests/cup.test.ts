import { beforeAll, describe, expect, it } from "vitest";
import { Profile } from "../src/app/profile";
import { RaceBook } from "../src/app/raceBook";
import { CARS } from "../src/game/content/cars";
import { REWARDS } from "../src/game/content/economy";
import { CUP_TRACKS } from "../src/game/cup";
import { Match } from "../src/game/match";
import { loadPhysics } from "../src/game/sim/sim";
import { drive, memoryStore, TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

/** Одна гонка кубка с перезапуском игры перед ней: прогресс берётся из хранилища. */
function race(store: ReturnType<typeof memoryStore>, seed: number, strong: boolean) {
  const profile = new Profile(store);
  const id = profile.cupTrack;
  const kit = TRACK_KITS.find((k) => k.id === id)!;
  const match = new Match(kit.track, seed, profile.setup, kit.routes);
  const book = new RaceBook();
  book.open(profile, "cup", id, profile.levelFor(true));
  let atFinish = -1;
  drive(match, seed, strong, () => {
    book.watch(match);
    if (atFinish < 0 && match.player.race.finish !== null) atFinish = profile.data.credits;
    return match.sim.racers.every((r) => r.race.finish !== null);
  });
  book.watch(match);
  const { outcome } = book;
  const place = match.sim.placeOf(match.player);
  // Соперники доезжали, награда при этом не менялась.
  expect(profile.data.credits).toBe(atFinish);
  book.leave();
  // Пока грузится следующая трасса, прошлый финиш не считается ещё раз.
  book.watch(match);
  expect(profile.data.credits).toBe(atFinish);
  match.sim.dispose();
  return { id, place, outcome: outcome! };
}

describe.each(CARS.map((c) => [c.name, c] as const))("кубок на машине «%s»", (_, car) => {
  it.each([[true, 10], [false, 40]] as const)("проходится до конца, деньги и очки сходятся (сильный игрок: %s)", (strong, seed) => {
    const store = memoryStore();
    const start = new Profile(store);
    start.data.cars[car.id] ??= { engine: 1, tyres: 1, hull: 1 };
    start.chooseCar(car.id);
    const done = CUP_TRACKS.map((_t, i) => race(store, seed + i, strong));
    expect(done.map((d) => d.id)).toEqual(CUP_TRACKS);
    const end = new Profile(store);
    expect(end.data.credits).toBe(done.reduce((sum, d) => sum + REWARDS[d.place - 1], 0));
    expect(end.data.races).toBe(3);
    expect(end.data.cup).toBeNull();
    expect(end.module("mine")).toBeDefined();
    const last = done[2].outcome;
    expect(last.cup!.verdict).not.toBe("");
    const points = [6, 4, 2, 1];
    expect(last.cup!.rows.find((r) => r.id === "player")!.points).toBe(done.reduce((sum, d) => sum + points[d.place - 1], 0));
    const won = last.cup!.rows[0].id === "player";
    expect(end.data.cupsWon).toBe(won ? 1 : 0);
    expect(end.data.liveries.includes("port")).toBe(won);
  });
});
