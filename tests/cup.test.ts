import { beforeAll, describe, expect, it } from "vitest";
import { Profile } from "../src/app/profile";
import { RaceBook } from "../src/app/raceBook";
import { tieText } from "../src/app/ui/cup";
import { CARS } from "../src/game/content/cars";
import { REWARDS } from "../src/game/content/economy";
import { cupDef } from "../src/game/content/cups";
import { bestCup, type CupRecord, cupTable, tieOf, totalTime } from "../src/game/cup";
import { Match } from "../src/game/match";
import { loadPhysics } from "../src/game/sim/sim";
import { drive, memoryStore, TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const { tracks: CUP_TRACKS } = cupDef("port");

/** Одна гонка кубка с перезапуском игры перед ней: прогресс берётся из хранилища. */
function race(store: ReturnType<typeof memoryStore>, seed: number, strong: boolean) {
  const profile = new Profile(store);
  const id = profile.cupTrack;
  const round = profile.cupRace;
  const kit = TRACK_KITS.find((k) => k.id === id)!;
  const match = new Match(kit.track, seed, profile.setup, kit.routes);
  const book = new RaceBook();
  book.open(profile, { mode: "cup", track: id, level: profile.levelFor(true), car: profile.data.car, cup: profile.run?.id ?? "cup-1" });
  drive(match, seed, strong, () => match.player.race.finish !== null);
  const place = match.sim.placeOf(match.player);
  book.watch(match);
  // Игрок на финише, а остальные ещё едут: этап ждёт всех.
  if (!match.settled) {
    expect(book.counting(match)).toBe(true);
    expect(book.outcome).toBeNull();
    expect(profile.cupRace).toBe(round);
  }
  // Досчёт идёт кусками, как на экране, и приходит туда же.
  for (let i = 0; i < 1e4 && !match.conclude(0); i++) book.watch(match);
  expect(match.sim.racers.every((r) => r.race.finish !== null)).toBe(true);
  book.watch(match);
  const { outcome } = book;
  const atFinish = profile.data.credits;
  expect(match.sim.placeOf(match.player)).toBe(place);
  book.watch(match);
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
    expect(end.data.runs).toEqual({});
    expect(end.module("mine")).toBeDefined();
    const { cup } = done[2].outcome;
    const points = [6, 4, 2, 1];
    const mine = done.reduce((sum, d) => sum + points[d.place - 1], 0);
    expect(cup!.total.points).toBe(mine);
    expect(done.map((d) => [d.outcome.cup!.stage, d.outcome.cup!.place, d.outcome.cup!.gained])).toEqual(done.map((d, k) => [k + 1, d.place, points[d.place - 1]]));
    expect(done[1].outcome.cup!.record).toBeNull();
    // Итог лежит в истории, приз выдан один раз и сразу.
    const won = cup!.rows[0].id === "player";
    const [record] = end.data.cups;
    expect(end.data.cups).toHaveLength(1);
    expect(record).toMatchObject({ id: "cup-1", order: cup!.rows.map((r) => r.id), points: cup!.rows.map((r) => r.points), prize: won ? "granted" : null, seen: false, restored: false });
    expect(record.stages.map((q) => [q.track, q.car, q.times.length])).toEqual(CUP_TRACKS.map((t) => [t, car.id, 4]));
    for (const q of record.stages) expect(q.times.every((t, k) => t !== null && (k === 0 || t >= q.times[k - 1]!))).toBe(true);
    expect(end.data).toMatchObject({ cupsDone: 1, cupsWon: won ? 1 : 0, podiums: cup!.total.place <= 3 ? 1 : 0 });
    expect(end.data.liveries.includes("port")).toBe(won);
  });
});

describe("ничья", () => {
  const TEAMS = ["player", "baklan", "krab", "yakir"];
  const stages = [["yakir", "baklan", "player", "krab"], ["player", "yakir", "baklan", "krab"], ["baklan", "player", "yakir", "krab"]];
  const name = (id: string) => ({ baklan: "Баклан", krab: "Краб", yakir: "Якір" })[id] ?? id;

  it("пример из плана: у троих по 12 очок, выше тот, кто лучше на последнем этапе", () => {
    const rows = cupTable(stages, TEAMS);
    expect(rows.map((r) => [r.id, r.points])).toEqual([["baklan", 12], ["player", 12], ["yakir", 12], ["krab", 3]]);
    expect(tieText(tieOf(rows, "player")!, name)).toBe("По 12 очок. Баклан виграв останній етап, ти фінішував другим");
    expect(tieText(tieOf(rows, "yakir")!, name)).toBe("По 12 очок. На останньому етапі ти фінішував другим, Якір третім");
    expect(tieOf(rows, "krab")).toBeNull();
  });

  it("игрок выше соперника с теми же очками", () => {
    const rows = cupTable([stages[0], stages[2], stages[1]], TEAMS);
    expect(rows[0].id).toBe("player");
    expect(tieText(tieOf(rows, "player")!, name)).toBe("По 12 очок. Ти виграв останній етап, Якір фінішував другим");
  });
});

describe("лучший кубок", () => {
  const make = (id: string, over: Partial<CupRecord>, times: (number | null)[] = [100, 101, 102, 103]): CupRecord => ({
    id, cup: "port", rules: 4, level: "normal", started: 1, ended: 2, names: {}, order: ["player", "a", "b", "c"], points: [14, 10, 8, 7], prize: null, seen: true, restored: false,
    stages: CUP_TRACKS.map((track) => ({ track, order: ["player", "a", "b", "c"], times, car: null })), ...over,
  });

  it("сначала место, потом очки, потом время, а DNF быстрым не бывает", () => {
    const second = make("2", { order: ["a", "player", "b", "c"], points: [18, 12, 6, 3] });
    const slow = make("slow", {});
    const fast = make("fast", {}, [90, 101, 102, 103]);
    const dnf = make("dnf", {}, [null, null, null, null]);
    const rich = make("rich", { points: [16, 9, 8, 6] }, [120, 121, 122, 123]);
    expect(totalTime(dnf, "player")).toBe(Infinity);
    expect(bestCup([second, slow, fast, dnf], "player", "normal", "port")!.id).toBe("fast");
    expect(bestCup([fast, rich, second], "player", "normal", "port")!.id).toBe("rich");
    expect(bestCup([dnf, second], "player", "normal", "port")!.id).toBe("dnf");
  });

  it("сравнивает только одну сложность и одни правила", () => {
    const easy = make("easy", { level: "easy" });
    const old = make("old", { rules: 3 });
    expect(bestCup([easy, old], "player", "normal", "port")).toBeNull();
    expect(bestCup([easy, old], "player", "easy", "port")!.id).toBe("easy");
    expect(bestCup([old], "player", "normal", "port", 3)!.id).toBe("old");
  });
});
