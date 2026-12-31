import { beforeAll, describe, expect, it } from "vitest";
import { Profile } from "../src/app/profile";
import { RaceBook } from "../src/app/raceBook";
import { finalRows } from "../src/app/ui/finals";
import { formatGap, formatTime } from "../src/app/ui/format";
import { REWARDS } from "../src/game/content/economy";
import { Match } from "../src/game/match";
import { loadPhysics } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { drive, memoryStore, TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const [kit] = TRACK_KITS;
const idle = createCommands();

/** Игрок стоит на тормозе, пока не доедут все соперники. */
function leftBehind(mode: "single" | "cup", free = false, old = false) {
  const profile = new Profile(memoryStore(), free);
  const match = new Match(kit.track, 5, profile.setup, kit.routes);
  const book = new RaceBook();
  if (old) profile.data.runs.port = { id: "old-1", cup: "port", rules: 3, level: "normal", started: 0, names: {}, stages: [] };
  book.open(profile, { mode, track: kit.id, level: "normal", car: profile.data.car, cup: "old-1" });
  while (!match.last && match.sim.time < 200) {
    // Последний бот ещё едет: закончить раньше времени нельзя.
    if (match.sim.tick % 600 === 0) {
      book.retire(match);
      expect(book.outcome).toBeNull();
    }
    match.step({ ...idle, brake: true });
  }
  expect(match.last).toBe(true);
  return { profile, match, book };
}

describe("последний на трассе", () => {
  it("завершает заезд раньше: четвёртое место и DNF, без времени, рекорда и денег", () => {
    const { profile, match, book } = leftBehind("single");
    const before = structuredClone(profile.data);
    expect(book.stakes).toContain("без кредитів");
    expect(book.stakes).toContain(`+${REWARDS[3]}`);
    book.retire(match);
    expect(book.outcome).toMatchObject({ retired: true, reward: null, cup: null });
    expect(match.player.race.finish).toBeNull();
    const rows = finalRows(match, true);
    expect(rows.map((r) => r.cells[0])).toEqual(["1", "2", "3", "4"]);
    expect(rows[3]).toMatchObject({ me: true, cells: ["4", "Ти", "DNF", "", "–"] });
    for (const r of rows.slice(0, 3)) expect(r.cells[2]).toMatch(/^\d:\d\d,\d\d$/);
    book.watch(match);
    book.leave();
    expect(profile.data).toEqual(before);
  });

  it("в кубке досрочное завершение — последнее место, DNF и одно очко", () => {
    const { profile, match, book } = leftBehind("cup");
    expect(book.stakes).toContain("У кубок піде 4 місце: +1 очко");
    expect(book.retire(match)).toBe(true);
    expect(book.retire(match)).toBe(false);
    book.watch(match);
    expect(book.final).toBe(true);
    expect(book.outcome).toMatchObject({ retired: true, reward: null, cup: { stage: 1, place: 4, gained: 1, total: { points: 1 }, record: null } });
    expect(profile.cupRace).toBe(1);
    const [stage] = profile.run!.stages;
    expect(stage.order[3]).toBe("player");
    expect(stage.times[3]).toBeNull();
    expect(stage.times.slice(0, 3).every((t) => t !== null)).toBe(true);
    expect(profile.data).toMatchObject({ credits: 0, races: 0, best: {} });
    book.leave();
    expect(profile.cupRace).toBe(1);
  });

  it("в серии, начатой до версии 0.4, такую гонку по-прежнему можно проехать ещё раз", () => {
    const { profile, match, book } = leftBehind("cup", false, true);
    expect(book.stakes).toContain("можна проїхати ще раз");
    expect(book.retire(match)).toBe(false);
    expect(book.outcome).toMatchObject({ retired: true, cup: null, onward: "Ще раз" });
    expect(book.final).toBe(false);
    expect(profile.cupRace).toBe(0);
  });

  it("доезжает на круг позже и получает обычную награду один раз", () => {
    const { profile, match, book } = leftBehind("single");
    drive(match, 5, true, () => match.player.race.finish !== null || match.sim.time > 260);
    expect(match.player.race.finish).not.toBeNull();
    for (let i = 0; i < 200; i++) {
      book.watch(match);
      match.step(idle);
    }
    expect(match.sim.placeOf(match.player)).toBe(4);
    expect(profile.data.credits).toBe(REWARDS[3]);
    expect(profile.data.races).toBe(1);
  });

  it("в свободном режиме выплат нет ни так, ни так", () => {
    const { match, book, profile } = leftBehind("single", true);
    const before = structuredClone(profile.data);
    expect(book.stakes).toContain("нагород немає");
    book.retire(match);
    expect(book.outcome!.reward).toBeNull();
    book.watch(match);
    expect(profile.data).toEqual(before);
  });
});

describe("время и отрыв", () => {
  it("отрыв от минуты показывается минутами", () => {
    expect(formatGap(114.43)).toBe("+1:54,43");
    expect(formatGap(-61.2)).toBe("−1:01,20");
    expect(formatGap(4.2)).toBe("+4,20");
    expect(formatGap(59.999)).toBe("+1:00,00");
    expect(formatTime(91.83)).toBe("1:31,83");
  });
});
