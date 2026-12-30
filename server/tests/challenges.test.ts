import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { Duels, type TrialRecord } from "../../src/app/online/duels";
import { TrialRide, type TrialTerms } from "../../src/app/trialRide";
import { Bot } from "../../src/game/ai/bot";
import { seeded } from "../../src/game/ai/random";
import { AUTOPILOT } from "../../src/game/content/rivals";
import { loadPhysics } from "../../src/game/sim/sim";
import { createCommands } from "../../src/game/sim/types";
import { toBase64 } from "../../src/online/inputs";
import type { GhostData } from "../../src/online/protocol";
import { TRACK_KITS } from "../../tests/helpers";
import { buildApp } from "../app";
import type { Db } from "../db";
import { inlineJudge } from "../judge";
import { signInitData } from "../telegram";
import { freshDb, withDb } from "./base";
import { type Device, device, Wire } from "./client";

const TOKEN = "123456:TEST-throwaway-token";
const BASE: TrialTerms = { track: "terminal-07", car: "shershen", levels: { engine: 1, tyres: 1, hull: 1 } };

/** Проехать испытание тем же кодом, что и в игре. */
function ride(terms: TrialTerms, pace: number, ghost: GhostData | null = null): TrialRecord {
  const kit = TRACK_KITS.find((k) => k.id === terms.track)!;
  const trial = new TrialRide(kit, terms, "yellow", ghost);
  const bot = new Bot(kit.routes, { ...AUTOPILOT, pace }, seeded(4));
  const cmd = createCommands();
  while (!trial.record) {
    if (trial.race.sim.countdown === 0) bot.drive(trial.race.player, trial.race.sim.racers, cmd);
    trial.step(cmd);
  }
  trial.dispose();
  return trial.record;
}

withDb("вызовы на сервере", () => {
  let db: Db;
  let app: FastifyInstance;
  let slow: TrialRecord;
  let fast: TrialRecord;
  beforeAll(async () => {
    await loadPhysics();
    db = await freshDb("challenge_tests");
    app = buildApp({ db, judge: inlineJudge, botToken: TOKEN });
    slow = ride(BASE, 0.7);
    fast = ride(BASE, 0.9);
  });
  afterAll(async () => {
    await app?.close();
    await db?.end();
  });
  beforeEach(() => void new Wire(app));

  const player = async (launch: Parameters<typeof device>[0] = null) => {
    const d = await device(launch);
    return { ...d, duels: new Duels(d.api, d.desk), name: d.desk.account!.name };
  };
  const post = (d: Device, url: string, payload: object) =>
    app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${d.api.token}` } });

  it("друг открывает вызов, едет за призраком и попадает в таблицу", async () => {
    const [author, friend] = [await player(), await player()];
    const thrown = await author.duels.create(slow);
    expect(thrown).toMatchObject({ time: slow.time, improved: true });
    const { id } = thrown.challenge;
    expect(id).toMatch(/^[A-Z0-9]{8}$/);

    await friend.duels.open(id);
    const seen = friend.duels.challenge!;
    expect(seen).toMatchObject({ ...BASE, id, by: author.name, open: true, table: [{ name: author.name, time: slow.time, me: false }] });
    expect(seen.ghost).toMatchObject({ name: author.name, time: slow.time, me: false });

    // Призрак ни на что не влияет: те же нажатия дают то же время.
    expect(ride(seen, 0.9, seen.ghost).time).toBe(fast.time);
    const { time, improved, challenge } = await friend.duels.attempt(id, fast);
    expect([time, improved]).toEqual([fast.time, true]);
    expect(challenge.table.map((l) => [l.name, l.time, l.me])).toEqual([
      [friend.name, fast.time, true],
      [author.name, slow.time, false],
    ]);
    // Каждый едет за лучшим из других, а не за собой.
    expect(challenge.ghost!.name).toBe(author.name);
    await author.duels.open(id);
    expect(author.duels.challenge!.ghost).toMatchObject({ name: friend.name, time: fast.time });
  });

  it("вызов на «Кашалоте»: друг едет на такой же машине", async () => {
    const [author, friend] = [await player(), await player()];
    const mine = ride({ ...BASE, car: "kashalot" }, 0.7);
    const { id } = (await author.duels.create(mine)).challenge;
    await friend.duels.open(id);
    const seen = friend.duels.challenge!;
    expect(seen).toMatchObject({ car: "kashalot", open: true, table: [{ time: mine.time }] });
    const better = ride(seen, 0.9, seen.ghost);
    expect(await friend.duels.attempt(id, better)).toMatchObject({ time: better.time, improved: true });
  });

  it("время считает сервер: приписанное, чужое и оборванное не проходит", async () => {
    const [author, cheat] = [await player(), await player()];
    const { id } = (await author.duels.create(slow)).challenge;
    const url = `/api/challenges/${id}/attempts`;
    const inputs = toBase64(slow.inputs);

    // Поля времени сервер не читает.
    const forged = await post(cheat, url, { paint: "red", inputs, time: 1, best: 0.3, finish: 1 });
    expect(forged.json()).toMatchObject({ time: slow.time });

    const quarry = ride({ ...BASE, track: "quarry" }, 0.9);
    const tuned = ride({ ...BASE, levels: { engine: 3, tyres: 3, hull: 1 } }, 0.9);
    const half = fast.inputs.slice(0, Math.floor(fast.inputs.length / 2));
    const results = [];
    for (const tape of [quarry.inputs, tuned.inputs, half, new Uint8Array([1, 2, 3])]) {
      const r = await post(cheat, url, { paint: "red", inputs: toBase64(tape) });
      results.push(r.statusCode === 200 ? r.json().time : r.json().error);
    }
    // Запись с другой трассы или с прокачанной машины здесь либо не доезжает, либо даёт честное время этой машины.
    for (const r of results) expect(r === "bad-run" || r >= fast.time - 5, String(r)).toBe(true);
    expect(results.slice(2)).toEqual(["bad-run", "bad-run"]);
    expect(results).not.toContain(tuned.time);
  }, 60_000);

  it("в таблице остаётся лучший заезд", async () => {
    const d = await player();
    const { id } = (await d.duels.create(fast)).challenge;
    const worse = await d.duels.attempt(id, slow);
    expect(worse).toMatchObject({ time: slow.time, improved: false });
    expect(worse.challenge.table).toEqual([{ name: d.name, time: fast.time, me: true }]);
    // Других нет, впереди едет свой же призрак.
    expect(worse.challenge.ghost).toMatchObject({ me: true, time: fast.time });
    const same = await Promise.all([d.duels.attempt(id, fast), d.duels.attempt(id, fast)]);
    expect(same.map((r) => [r.improved, r.challenge.table.length])).toEqual([[false, 1], [false, 1]]);
  });

  it("после смены дороги или физики старый вызов виден, но закрыт", async () => {
    const d = await player();
    const { id } = (await d.duels.create(slow)).challenge;
    await db.query("update challenges set rules = 'old' where id = $1", [id]);
    await d.duels.open(id);
    expect(d.duels.challenge).toMatchObject({ open: false, table: [{ time: slow.time }] });
    await expect(d.duels.attempt(id, fast)).rejects.toMatchObject({ reason: "old-rules" });
  });

  it("неизвестный вызов и негодные условия", async () => {
    const d = await player();
    await expect(d.duels.open("ZZZZ2222")).rejects.toMatchObject({ reason: "not-found" });
    await expect(d.duels.attempt("ZZZZ2222", slow)).rejects.toMatchObject({ reason: "not-found" });
    const good = { track: "terminal-07", car: "shershen", levels: BASE.levels, paint: "red", inputs: toBase64(slow.inputs) };
    for (const bad of [{ track: "moon" }, { car: "tank" }, { levels: { engine: 99, tyres: 1, hull: 1 } }, { levels: {} }, { paint: "gold" }, { inputs: 5 }]) {
      expect((await post(d, "/api/challenges", { ...good, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await app.inject({ url: "/api/challenges/ZZZZ2222" })).statusCode).toBe(401);
  });

  it.each(["telegram", "browser"] as const)("при привязке заезды двух профилей сходятся в один, остаётся лучший: %s", async (keep) => {
    const user = JSON.stringify({ id: keep === "browser" ? 77 : 78, first_name: "Оля" });
    const data = new URLSearchParams({ user, auth_date: String(Math.floor(Date.now() / 1000)) });
    data.set("hash", signInitData(data, TOKEN));
    const phone = await player({ initData: data.toString(), start: "" });
    const browser = await player();
    const shared = (await phone.duels.create(slow)).challenge.id;
    const own = (await browser.duels.create(slow)).challenge.id;
    await browser.duels.attempt(shared, fast);

    const { code } = await browser.api.post<{ code: string }>("link");
    const { name } = await phone.api.post<{ name: string }>("link/confirm", { code, keep });
    for (const d of [phone, browser]) {
      await d.duels.open(shared);
      expect(d.duels.challenge).toMatchObject({ by: name, table: [{ name, time: fast.time, me: true }] });
      expect(d.duels.challenge!.table).toHaveLength(1);
      await d.duels.open(own);
      expect(d.duels.challenge).toMatchObject({ by: name, table: [{ time: slow.time, me: true }] });
    }
  });
});
