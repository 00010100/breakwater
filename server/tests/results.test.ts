import { afterAll, beforeAll, expect, it } from "vitest";
import { loadPhysics } from "../../src/game/sim/sim";
import { botEntrant, type Entrant, equalSpec } from "../../src/online/room";
import { RIVALS } from "../../src/game/content/rivals";
import { noFeats, noShots } from "../../src/game/shots";
import { REWARDS } from "../../src/game/content/economy";
import { SIM_VERSION } from "../../src/online/rules";
import { TRACK_KITS } from "../../tests/helpers";
import { accountOf, signInGuest } from "../accounts";
import type { Db } from "../db";
import { lapBoard, loadSeries, ratingBoard, readRace, readRaces, readSeries, seriesByCode } from "../history";
import { loadKits } from "../jobs";
import { readProfile } from "../profiles";
import { drainOutbox, ratingChanges, ratingOf } from "../ratings";
import { abortLost, beginRace, keepSaving, saveRace } from "../results";
import type { Entry, RaceRecord } from "../room";
import { freshDb, withDb } from "./base";
import { LOOK, PEOPLE } from "./lineup";

const [KIT] = TRACK_KITS;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

withDb("запись сетевых гонок", () => {
  let db: Db;
  let people: string[];
  beforeAll(async () => {
    await loadPhysics();
    await loadKits();
    db = await freshDb("results_tests");
  });
  afterAll(async () => db?.end());

  const guests = async (n: number) => {
    people = [];
    for (let i = 0; i < n; i++) people.push((await accountOf(db, (await signInGuest(db)).token))!.id);
  };

  /** Готовый заезд: люди приехали в порядке order, остальные места за ботами. */
  function raceDone(n: number, order: readonly number[], over: Partial<RaceRecord> = {}, rated = false, dnf: readonly number[] = []): RaceRecord {
    const entrants = [0, 1, 2, 3].map((seat): Entrant => (seat < people.length ? { id: `p${seat + 1}`, seat, name: PEOPLE[seat], bot: false, paint: "red", spec: equalSpec(LOOK), drift: false } : botEntrant(RIVALS[seat - people.length], seat)));
    return {
      id: uuid(n), mode: rated ? "quick" : "room", code: "ABCDEF", rules: { track: KIT.id, cup: null, bots: true, level: "normal", own: false }, startedAt: Date.now() - 200_000,
      start: { n: 1, race: uuid(n), track: KIT.id, level: "normal", seed: 5, entrants, rated, own: false, stage: null },
      rows: order.map((seat, i) => ({
        car: seat, entrant: entrants[seat], account: people[seat] ?? null, place: i + 1, points: null, dnf: dnf.includes(seat), time: dnf.includes(seat) ? null : 180_000 + i * 1234,
        laps: [{ time: 60_000 + i, void: null, returns: 0 }, { time: 59_000 + i, void: "alone", returns: 1 }], shots: { ...noShots(), fired: 3 }, feats: noFeats(), reward: entrants[seat].bot || dnf.includes(seat) ? 0 : REWARDS[i],
      })),
      series: null, ...over,
    };
  }
  const ledger = async () => (await db.query<{ n: number }>("select count(*)::int as n from ledger")).rows[0].n;

  it("места, круги и деньги пишутся один раз, сколько бы раз запись ни повторили", async () => {
    await guests(2);
    const race = raceDone(1, [1, 0, 2, 3]);
    await beginRace(db, race, KIT);
    const [first, second] = await Promise.all([saveRace(db, race, KIT), saveRace(db, race, KIT)]);
    const again = await saveRace(db, race, KIT);
    expect(first).toEqual(second);
    expect(again).toEqual(first);
    expect(first.get(people[1])).toEqual({ reward: 150, credits: 150, rating: null });
    expect(first.get(people[0])).toEqual({ reward: 120, credits: 120, rating: null });
    expect(await ledger()).toBe(2);
    const { data } = await readProfile(db, people[1]);
    expect(data).toMatchObject({ credits: 150, races: 1, best: { [KIT.id]: 60 } });
    // Начало, которое пришло позже итога, гонку не открывает снова.
    await beginRace(db, race, KIT);
    expect((await db.query("select status from races where id = $1", [race.id])).rows).toEqual([{ status: "done" }]);
    // Запись, которая не удалась посередине, не оставляет половины.
    const broken = raceDone(2, [0, 1, 2, 3]);
    broken.rows[3].place = null as unknown as number;
    await expect(saveRace(db, broken, KIT)).rejects.toThrow();
    expect((await db.query("select 1 from races where id = $1", [uuid(2)])).rowCount).toBe(0);
    expect(await ledger()).toBe(2);
  });

  it("историю видят её участники, чужой не видит, читается она по страницам", async () => {
    await guests(2);
    for (let i = 10; i < 35; i++) await saveRace(db, raceDone(i, i % 2 ? [0, 1, 2, 3] : [1, 0, 2, 3]), KIT);
    const page = await readRaces(db, people[0], {});
    expect(page.rows).toHaveLength(20);
    const rest = await readRaces(db, people[0], {}, page.next!);
    expect(rest.next).toBeNull();
    expect(new Set([...page.rows, ...rest.rows].map((r) => r.id)).size).toBe(25);
    expect(page.rows[0]).toMatchObject({ mode: "room", track: KIT.id, people: ["Іван"], dnf: false, stage: null });
    expect((await readRaces(db, people[0], { mode: "quick" })).rows).toEqual([]);
    expect((await readRaces(db, people[0], { mode: "room", track: KIT.id, car: "shershen", level: "normal" })).rows).toHaveLength(20);
    const race = await readRace(db, people[0], page.rows[0].id);
    expect(race.table.map((r) => [r.place, r.bot, r.me])).toEqual(expect.arrayContaining([[3, true, false], [4, true, false]]));
    expect(race.laps).toEqual([{ time: expect.any(Number), void: null, returns: 0 }, { time: expect.any(Number), void: "alone", returns: 1 }]);
    expect(race.shots!.fired).toBe(3);
    const [stranger] = [people[0]];
    await guests(1);
    expect(people[0]).not.toBe(stranger);
    await expect(readRace(db, people[0], page.rows[0].id)).rejects.toMatchObject({ reason: "not-found" });
    const board = await lapBoard(db, stranger, KIT.id);
    // Круг вне зачёта в рекорды не попал.
    expect(board.rows.find((r) => r.me)!.value).toBeGreaterThanOrEqual(60_000);
  });

  it("рейтинг меняется один раз, сумма почти нулевая, недоехавший теряет", async () => {
    await guests(4);
    const race = raceDone(50, [2, 0, 1, 3], {}, true, [3]);
    const paid = await saveRace(db, race, KIT);
    await saveRace(db, race, KIT);
    await drainOutbox(db);
    const changes = people.map((id) => paid.get(id)!.rating!.change);
    expect(changes).toEqual([5, -5, 16, -16]);
    expect(await Promise.all(people.map((id) => ratingOf(db, id)))).toEqual([1005, 995, 1016, 984]);
    expect(paid.get(people[3])).toMatchObject({ reward: 0, credits: 0 });
    const { rows } = await ratingBoard(db, people[0]);
    expect(rows.map((r) => [r.place, r.value, r.me])).toEqual([[1, 1016, false], [2, 1005, true], [3, 995, false], [4, 984, false]]);
    expect((await db.query("select 1 from outbox where done_at is null")).rowCount).toBe(0);
    // Сильный обыграл слабого: получил меньше, чем слабый за победу над сильным.
    expect(ratingChanges([{ rating: 1400, place: 1 }, { rating: 1000, place: 2 }])[0]).toBeLessThan(5);
    expect(ratingChanges([{ rating: 1000, place: 1 }, { rating: 1400, place: 2 }])[0]).toBeGreaterThan(27);
  });

  it("серия: этапы, очки, перерыв, продолжение и ливрея за победу", async () => {
    await guests(2);
    const entries: (Entry | null)[] = [
      { account: people[0], bot: null, name: "Оля", points: 0, places: [] },
      { account: people[1], bot: null, name: "Іван", points: 0, places: [] },
      { account: null, bot: "baklan", name: "Баклан", points: 0, places: [] },
      { account: null, bot: "krab", name: "Краб", points: 0, places: [] },
    ];
    const ride = (n: number, stage: number) => {
      const order = [0, 1, 2, 3];
      order.forEach((seat, i) => {
        entries[seat]!.places.push(i + 1);
        entries[seat]!.points += [6, 4, 2, 1][i];
      });
      const race = raceDone(n, order, { mode: "room-cup", series: { id: uuid(900), cup: "port", done: stage, entries: structuredClone(entries), over: stage === 3 } });
      race.start.stage = { cup: "port", number: stage, of: 3 };
      return race;
    };
    await saveRace(db, ride(60, 1), KIT);
    expect(await readSeries(db, people[0], true)).toMatchObject([{ id: uuid(900), done: 1, of: 3, over: false, rows: [{ name: "Оля", me: true, points: 6 }, {}, {}, {}] }]);
    expect(await seriesByCode(db, people[1], "ABCDEF")).toBe(uuid(900));
    const saved = await loadSeries(db, people[1], uuid(900));
    expect(saved!.series).toEqual({ id: uuid(900), cup: "port", done: 1, entries });
    // Тот же этап второй раз не записать: результат не переигрывают.
    const twice = ride(61, 1);
    await expect(saveRace(db, twice, KIT)).rejects.toThrow();
    expect((await loadSeries(db, people[1], uuid(900)))!.series.done).toBe(1);
    for (const e of entries) {
      e!.places.pop();
      e!.points -= [6, 4, 2, 1][entries.indexOf(e)];
    }
    await saveRace(db, ride(62, 2), KIT);
    await saveRace(db, ride(63, 3), KIT);
    expect(await readSeries(db, people[0], true)).toEqual([]);
    expect(await loadSeries(db, people[0], uuid(900))).toBeNull();
    const { rows } = await db.query("select place, points, prize from cup_entries where run_id = $1 order by seat", [uuid(900)]);
    expect(rows).toEqual([{ place: 1, points: 18, prize: "granted" }, { place: 2, points: 12, prize: null }, { place: 3, points: 6, prize: null }, { place: 4, points: 3, prize: null }]);
    expect((await readProfile(db, people[0])).data.liveries).toContain("port");
    expect((await readProfile(db, people[1])).data.liveries).not.toContain("port");
  });

  it("гонку упавшего сервера прерывает без мест и штрафа, поздний итог её всё же закрывает", async () => {
    await guests(2);
    const race = raceDone(70, [0, 1, 2, 3], { startedAt: Date.now() - 20 * 60_000 });
    await beginRace(db, race, KIT);
    await beginRace(db, raceDone(71, [0, 1, 2, 3]), KIT);
    expect(await abortLost(db)).toBe(1);
    expect((await db.query("select status, reason from races where id = $1", [race.id])).rows).toEqual([{ status: "aborted", reason: "server" }]);
    expect((await db.query("select 1 from race_participants where race_id = $1", [race.id])).rowCount).toBe(0);
    await saveRace(db, race, KIT);
    expect((await db.query("select status, reason, sim from races where id = $1", [race.id])).rows).toEqual([{ status: "done", reason: null, sim: SIM_VERSION }]);
  });

  it("запись повторяется, пока база не ответит", async () => {
    const waits: number[] = [];
    let left = 4;
    const work = async () => {
      if (left-- > 0) throw new Error("база молчит");
      return "записано";
    };
    const wait = async (s: number) => void waits.push(s);
    expect(await keepSaving(work, wait)).toBe("записано");
    expect(waits).toEqual([1, 3, 10, 30]);
    await expect(keepSaving(() => Promise.reject(new Error("никогда")), wait)).rejects.toThrow("никогда");
  });
});
