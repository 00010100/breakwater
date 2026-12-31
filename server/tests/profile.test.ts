import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { Profile } from "../../src/app/profile";
import { Bot } from "../../src/game/ai/bot";
import { seeded } from "../../src/game/ai/random";
import { REWARDS } from "../../src/game/content/economy";
import { DRIFT_SPOTS } from "../../src/game/content/driftSpots";
import { AUTOPILOT } from "../../src/game/content/rivals";
import { type SetupSpec, setupOf } from "../../src/game/content/upgrades";
import { Match } from "../../src/game/match";
import { loadPhysics } from "../../src/game/sim/sim";
import { createCommands } from "../../src/game/sim/types";
import { InputTape, toBase64 } from "../../src/online/inputs";
import type { RaceTicket } from "../../src/online/protocol";
import { SIM_VERSION } from "../../src/online/rules";
import { memoryStore, TRACK_KITS } from "../../tests/helpers";
import { buildApp } from "../app";
import type { Db } from "../db";
import { inlineJudge } from "../judge";
import { signInitData } from "../telegram";
import { freshDb, withDb } from "./base";
import { type Device, device, Wire } from "./client";

const TOKEN = "123456:TEST-throwaway-token";

/** Проехать гонку по билету, как это делает игра. pace слабого водителя даёт последние места. */
function ride({ seed, track, level, drift }: RaceTicket, spec: SetupSpec, pace = AUTOPILOT.pace) {
  const kit = TRACK_KITS.find((k) => k.id === track)!;
  const match = new Match(kit.track, 1, setupOf(spec), kit.routes);
  match.level = level;
  match.drift = drift;
  match.restart(seed);
  const bot = new Bot(kit.routes, { ...AUTOPILOT, pace, drift: DRIFT_SPOTS[track] }, seeded(9));
  const cmd = createCommands();
  const tape = new InputTape();
  while (match.player.race.finish === null) {
    if (match.sim.countdown === 0) bot.drive(match.player, match.sim.racers, cmd, match.sim.field);
    tape.push(cmd);
    match.step(cmd);
  }
  return { place: match.sim.placeOf(match.player), best: match.player.race.best!, tape: tape.encode() };
}

const telegram = (id: number, name = "Оля") => {
  const data = new URLSearchParams({ user: JSON.stringify({ id, first_name: name }), auth_date: String(Math.floor(Date.now() / 1000)) });
  data.set("hash", signInitData(data, TOKEN));
  return { initData: data.toString(), start: "" };
};

withDb("профиль на сервере", () => {
  let db: Db;
  let app: FastifyInstance;
  let wire: Wire;
  beforeAll(async () => {
    await loadPhysics();
    db = await freshDb("profile_tests");
    app = buildApp({ db, judge: inlineJudge, botToken: TOKEN });
  });
  afterAll(async () => {
    await app?.close();
    await db?.end();
  });
  beforeEach(() => {
    wire = new Wire(app);
  });

  /** Будто с начала гонки прошло достаточно времени. */
  const waitOut = (id: string) => db.query("update races set started_at = now() - interval '10 minutes' where id = $1", [id]);
  const call = (d: Device, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { authorization: `Bearer ${d.api.token}` } });
  const earned = async (d: Device) =>
    (await db.query<{ n: number; sum: number }>("select count(*)::int n, coalesce(sum(amount), 0)::int sum from ledger where account_id = $1", [d.desk.account!.id])).rows[0];
  /** Подарить денег прямо в базе: в игре такого запроса нет. */
  const gift = (d: Device, credits: number) =>
    db.query("update profiles set data = jsonb_set(data, '{credits}', to_jsonb($2::int)), version = version + 1 where account_id = $1", [d.desk.account!.id, credits]);

  it("гость начинает с нуля, что бы ни лежало в браузере, и остаётся собой после перезагрузки", async () => {
    const local = new Profile(memoryStore());
    local.data.credits = 99_999;
    const store = memoryStore({ "breakwater.profile": JSON.stringify(local.data) });
    const d = await device(null, store);
    expect(d.sync.profile.data).toEqual(Profile.of({}).data);
    const again = await device(null, store);
    expect(again.desk.account).toEqual(d.desk.account);
    // Профиль браузера никто не тронул.
    expect(JSON.parse(store.read("breakwater.profile")!).credits).toBe(99_999);
  });

  it("баланс, машины и место в запросе ничего не значат", async () => {
    const d = await device();
    for (const op of [
      { type: "buyCar", car: "skat", price: 0, credits: 99_999 },
      { type: "setCredits", credits: 99_999 },
      { type: "chooseCar", car: "skat" },
      { type: "finishRace", place: 1 },
      { type: "chooseCar", car: "__proto__" },
      { type: "constructor" },
    ]) {
      const r = await call(d, "POST", "/api/me/ops", { version: 1, op, data: { credits: 99_999 } });
      expect(r.statusCode, JSON.stringify(op)).toBeGreaterThanOrEqual(400);
    }
    const me = (await call(d, "GET", "/api/me")).json();
    expect(me.profile).toEqual({ version: 1, data: Profile.of({}).data });
  });

  it("без ключа и с чужим ключом ничего не отдаёт", async () => {
    for (const headers of [{}, { authorization: "Bearer " }, { authorization: `Bearer ${"x".repeat(32)}` }, { authorization: "Basic abc" }]) {
      expect((await app.inject({ url: "/api/me", headers })).statusCode).toBe(401);
    }
    const [a, b] = [await device(), await device()];
    const ticket = await a.sync.ticket({ track: "quarry" });
    expect((await call(b, "POST", `/api/races/${ticket.id}/finish`, { inputs: "AAAB" })).statusCode).toBe(404);
  });

  it("награда приходит за проверенную гонку и только один раз", async () => {
    const d = await device();
    const ticket = await d.sync.ticket({ track: "terminal-07" });
    const { place, best, tape } = ride(ticket, d.sync.profile.spec);
    await waitOut(ticket.id);
    const inputs = toBase64(tape);

    // Две одинаковые посылки сразу и третья следом.
    const replies = await Promise.all([1, 2].map(() => call(d, "POST", `/api/races/${ticket.id}/finish`, { inputs })));
    replies.push(await call(d, "POST", `/api/races/${ticket.id}/finish`, { inputs }));
    for (const r of replies) expect(r.json()).toMatchObject({ place, reward: REWARDS[place - 1] });
    const { data, version } = replies[2].json().profile;
    expect(data).toMatchObject({ credits: REWARDS[place - 1], races: 1, best: { "terminal-07": best } });
    expect(version).toBe(2);
    expect(await earned(d)).toEqual({ n: 1, sum: REWARDS[place - 1] });
  });

  it("дрифт: сервер помнит, что игрок ехал с ним, и повторяет гонку так же", async () => {
    const d = await device();
    expect((await d.sync.ticket({ track: "quarry" })).drift).toBe(false);
    const ticket = await d.sync.ticket({ track: "terminal-07" }, true);
    expect(ticket.drift).toBe(true);
    const { place, best, tape } = ride(ticket, d.sync.profile.spec, 0.8);
    await waitOut(ticket.id);
    const reply = await call(d, "POST", `/api/races/${ticket.id}/finish`, { inputs: toBase64(tape) });
    expect(reply.json()).toMatchObject({ place, reward: REWARDS[place - 1] });
    expect(reply.json().profile.data.best["terminal-07"]).toBe(best);
    // Чужое слово вместо да или нет сервер не принимает.
    expect((await call(d, "POST", "/api/races", { track: "quarry", sim: SIM_VERSION, drift: "yes" })).statusCode).toBe(400);
  });

  it("сложность: сервер кладёт её в билет и повторяет гонку на ней, кубок держит одну до конца", async () => {
    const d = await device();
    expect((await d.sync.ticket({ track: "quarry" })).level).toBe("normal");
    expect(d.sync.act({ type: "chooseLevel", level: "hard" })).toBe(true);
    await d.sync.refresh();
    const ticket = await d.sync.ticket({ cup: "port" });
    expect(ticket.level).toBe("hard");
    const { place, tape } = ride(ticket, d.sync.profile.spec);
    await waitOut(ticket.id);
    // Выбор уже другой, но гонка шла против сильных.
    d.sync.act({ type: "chooseLevel", level: "easy" });
    await d.sync.refresh();
    const r = await call(d, "POST", `/api/races/${ticket.id}/finish`, { inputs: toBase64(tape) });
    expect(r.json()).toMatchObject({ place, profile: { data: { level: "easy", runs: { port: { level: "hard" } } } } });
    expect((await d.sync.ticket({ cup: "port" })).level).toBe("hard");
    expect((await d.sync.ticket({ track: "quarry" })).level).toBe("easy");
  });

  it("страница прежней версии билета не получает, а гонка на старой физике не засчитывается", async () => {
    const d = await device();
    const old = await call(d, "POST", "/api/races", { track: "quarry" });
    expect([old.statusCode, old.json().error]).toEqual([409, "old-rules"]);
    const ticket = await d.sync.ticket({ track: "quarry" });
    await db.query("update races set sim = 1 where id = $1", [ticket.id]);
    const r = await call(d, "POST", `/api/races/${ticket.id}/finish`, { inputs: "AAAB" });
    expect(r.json().error).toBe("old-rules");
  });

  it("гонка, которой не было, не платит: чужая запись, обрывок, мусор, слишком быстро", async () => {
    const d = await device();
    const ticket = await d.sync.ticket({ track: "quarry" });
    const { tape } = ride(ticket, d.sync.profile.spec);
    const other = await d.sync.ticket({ track: "dry-dock" });
    await waitOut(other.id);
    const send = async (id: string, bytes: Uint8Array) => (await call(d, "POST", `/api/races/${id}/finish`, { inputs: toBase64(bytes) })).json().error;
    // Запись с другой трассы и зерна никуда не доезжает.
    expect(await send(other.id, tape)).toBe("bad-run");
    // Полторы минуты гонки через мгновение после старта.
    expect(await send(ticket.id, tape)).toBe("bad-run");
    await waitOut(ticket.id);
    expect(await send(ticket.id, tape.slice(0, tape.length - 60))).toBe("bad-run");
    expect(await send(ticket.id, Uint8Array.from([0x80, 0x99, 0xff]))).toBe("bad-run");
    expect((await call(d, "POST", `/api/races/${ticket.id}/finish`, { inputs: "не base64" })).statusCode).toBe(400);
    expect(await earned(d)).toEqual({ n: 0, sum: 0 });
    // Настоящая запись после всех попыток всё ещё засчитывается.
    expect(await send(ticket.id, tape)).toBeUndefined();
  });

  it("покупка списывает цену, версия растёт, старая версия ничего не покупает", async () => {
    const d = await device();
    await gift(d, 1000);
    const buy = (version: number) => call(d, "POST", "/api/me/ops", { version, op: { type: "buyCar", car: "skat" } });
    const stale = await buy(1);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: "conflict", profile: { version: 2, data: { credits: 1000 } } });
    // Два окна жмут «купить» одновременно: пройдёт одно.
    const both = await Promise.all([buy(2), buy(2)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const { profile } = (await call(d, "GET", "/api/me")).json();
    expect(profile).toMatchObject({ version: 3, data: { credits: 100, car: "skat" } });
    expect(await earned(d)).toEqual({ n: 1, sum: -900 });
  });

  it("профиль, записанный до «Кашалота»: машина в нём есть, и гонка на ней засчитывается", async () => {
    const d = await device();
    await db.query("update profiles set data = data #- '{cars,kashalot}' where account_id = $1", [d.desk.account!.id]);
    await d.sync.refresh();
    expect(d.sync.act({ type: "chooseCar", car: "kashalot" })).toBe(true);
    await d.sync.refresh();
    expect(d.errors.filter(Boolean)).toEqual([]);
    expect((await call(d, "GET", "/api/me")).json().profile.data).toMatchObject({ credits: 0, car: "kashalot" });
    const ticket = await d.sync.ticket({ track: "quarry" });
    const { place, tape } = ride(ticket, d.sync.profile.spec);
    await waitOut(ticket.id);
    const r = await call(d, "POST", `/api/races/${ticket.id}/finish`, { inputs: toBase64(tape) });
    expect(r.json()).toMatchObject({ place, reward: REWARDS[place - 1] });
  });

  it("игра показывает покупки сразу и сходится с сервером", async () => {
    const d = await device();
    await gift(d, 1500);
    await d.sync.refresh();
    expect(d.sync.act({ type: "buyCar", car: "buksyr" })).toBe(true);
    expect(d.sync.act({ type: "upgradePart", part: "engine" })).toBe(true);
    expect(d.sync.act({ type: "choosePaint", paint: "blue" })).toBe(true);
    // Денег на шасси уже нет: запрос не уходит.
    expect(d.sync.act({ type: "buyCar", car: "skat" })).toBe(false);
    expect(d.sync.profile.data).toMatchObject({ credits: 400, car: "buksyr", paint: "blue" });
    await d.sync.refresh();
    const { profile } = (await call(d, "GET", "/api/me")).json();
    expect(profile.data).toEqual(d.sync.profile.data);
    expect(d.errors.filter(Boolean)).toEqual([]);
  });

  it("второе окно с устаревшим профилем получает свежий и ничего не портит", async () => {
    const store = memoryStore();
    const one = await device(null, store);
    await gift(one, 1000);
    await one.sync.refresh();
    const two = await device(null, store);
    one.sync.act({ type: "buyCar", car: "skat" });
    await one.sync.refresh();
    two.sync.act({ type: "buyCar", car: "buksyr" });
    expect(two.sync.profile.data.car).toBe("buksyr");
    await expect.poll(() => two.errors).toContain("conflict");
    expect(two.sync.profile.data).toEqual(one.sync.profile.data);
    expect(two.sync.profile.data).toMatchObject({ credits: 100, car: "skat" });
  });

  it("связь пропала: покупка откатывается, законченная гонка ждёт и доходит позже", async () => {
    const store = memoryStore();
    const d = await device(null, store);
    await gift(d, 300);
    await d.sync.refresh();
    const ticket = await d.sync.ticket({ track: "quarry" });
    const { place, tape } = ride(ticket, d.sync.profile.spec);
    await waitOut(ticket.id);

    wire.down = true;
    d.sync.act({ type: "upgradePart", part: "engine" });
    expect(d.sync.profile.data.credits).toBe(100);
    await expect.poll(() => d.errors).toContain("offline");
    expect(d.sync.profile.data.credits).toBe(300);
    await d.sync.finish(ticket, tape);

    // Связь вернулась, страницу открыли заново. Первый ответ сервера потерялся.
    wire.down = false;
    const again = await device(null, store);
    wire.loseReplies = 1;
    await again.sync.deliver();
    await again.sync.deliver();
    await again.sync.deliver();
    await again.sync.refresh();
    expect(again.sync.profile.data.credits).toBe(300 + REWARDS[place - 1]);
    expect(again.sync.profile.data.races).toBe(1);
    expect(store.read("breakwater.unsent")).toBe("[]");
  });

  it("кубок идёт по порядку: чужую трассу не дают, каждая гонка считается один раз", async () => {
    const d = await device();
    const points: string[][] = [];
    for (let round = 0; round < 3; round++) {
      const [ticket, spare] = [await d.sync.ticket({ cup: "port" }), await d.sync.ticket({ cup: "port" })];
      expect(ticket.track).toBe(TRACK_KITS[round].id);
      const { place, tape } = ride(ticket, d.sync.profile.spec, 0.9);
      await waitOut(ticket.id);
      await waitOut(spare.id);
      await d.sync.finish(ticket, tape);
      await expect.poll(() => d.sync.profile.run?.stages.length ?? 3).toBe(round + 1);
      const { cups } = d.sync.profile.data;
      points.push((d.sync.profile.run ?? cups[0]).stages[round].order);
      expect(points[round].indexOf("player") + 1).toBe(place);
      // Переиграть законченную гонку кубка по запасному билету нельзя.
      const twice = ride(spare, d.sync.profile.spec, 0.9);
      expect((await call(d, "POST", `/api/races/${spare.id}/finish`, { inputs: toBase64(twice.tape) })).json().error).toBe("refused");
    }
    // Итог подведён сразу и лежит в истории на сервере.
    const { cups } = d.sync.profile.data;
    expect(cups).toHaveLength(1);
    const won = cups[0].order[0] === "player";
    expect(cups[0]).toMatchObject({ prize: won ? "granted" : null, seen: false, restored: false });
    expect(cups[0].stages.map((s) => s.order)).toEqual(points);
    d.sync.act({ type: "seeCup", cup: cups[0].id });
    const fresh = await d.sync.ticket({ cup: "port" });
    expect(fresh.track).toBe(TRACK_KITS[0].id);
    expect(fresh.cup).not.toBe(cups[0].id);
    d.sync.act({ type: "choosePaint", paint: "red" });
    await d.sync.refresh();
    expect(d.sync.profile.data.runs).toEqual({});
    expect(d.sync.profile.data).toMatchObject({ cupsDone: 1, cupsWon: won ? 1 : 0, cups: [{ id: cups[0].id, seen: true }] });
    expect(d.sync.profile.data.liveries.includes("port")).toBe(won);
  });

  it("имя чистится от лишнего, пустое не принимается", async () => {
    const d = await device();
    await d.desk.rename("  Капітан\u202E \n Врунгель і вся його команда ");
    expect(d.desk.account!.name).toBe("Капітан Врунгель і в");
    await expect(d.desk.rename("\u200B \n")).rejects.toMatchObject({ reason: "bad-request" });
    expect((await device(null, d.store)).desk.account!.name).toBe("Капітан Врунгель і в");
  });

  it("Telegram открывает один и тот же профиль, поддельная подпись — никакого", async () => {
    const [phone, desktop] = [await device(telegram(501)), await device(telegram(501))];
    expect(phone.desk.account).toEqual({ id: desktop.desk.account!.id, name: "Оля", telegram: true });
    expect(phone.api.token).not.toBe(desktop.api.token);
    expect((await device(telegram(502))).desk.account!.id).not.toBe(phone.desk.account!.id);
    const forged = telegram(501).initData.replace("501", "777");
    await expect(device({ initData: forged, start: "" })).rejects.toMatchObject({ reason: "bad-signature" });
    const off = buildApp({ db, judge: inlineJudge, botToken: "" });
    new Wire(off);
    expect((await off.inject({ method: "POST", url: "/api/session/telegram", payload: { initData: telegram(501).initData } })).statusCode).toBe(501);
    // Без токена бота игра внутри Telegram работает как гость.
    expect((await device(telegram(501))).desk.account!.telegram).toBe(false);
  });

  it.each(["browser", "telegram"] as const)("привязка: остаётся прогресс, который выбрали (%s)", async (keep) => {
    const browser = await device();
    const phone = await device(telegram(keep === "browser" ? 601 : 602));
    await gift(browser, 700);
    await gift(phone, 50);
    const { code } = await browser.api.post<{ code: string }>("link");
    const typed = `${code.slice(0, 4)} ${code.slice(4).toLowerCase()}`;
    expect(await phone.api.post("link/look", { code: typed })).toMatchObject({ browser: { credits: 700 }, telegram: { credits: 50, name: "Оля" } });
    await phone.api.post("link/confirm", { code: typed, keep });

    const [a, b] = [await browser.desk.enter(), await phone.desk.enter()];
    expect(a).toEqual(b);
    expect(a.account.telegram).toBe(true);
    expect(a.profile.data.credits).toBe(keep === "browser" ? 700 : 50);
    // Код одноразовый, а привязанный профиль второй раз не привязать.
    await expect(phone.api.post("link/confirm", { code, keep })).rejects.toMatchObject({ reason: "not-found" });
    await expect(browser.api.post("link")).rejects.toMatchObject({ reason: "refused" });
  });

  it("код привязки нельзя подобрать, просрочить или ввести из браузера", async () => {
    const browser = await device();
    const phone = await device(telegram(603));
    const { code } = await browser.api.post<{ code: string }>("link");
    await expect((await device()).api.post("link/look", { code })).rejects.toMatchObject({ reason: "refused" });
    await db.query("update link_codes set expires_at = now() - interval '1 second' where code = $1", [code]);
    await expect(phone.api.post("link/look", { code })).rejects.toMatchObject({ reason: "not-found" });
    const tries = await Promise.all(Array.from({ length: 45 }, () => phone.api.post("link/look", { code: "AAAA2222" }).catch((e) => e.reason)));
    expect(tries).toContain("busy");
  });
});
