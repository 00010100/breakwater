import { describe, expect, it } from "vitest";
import { CUP_HISTORY, Profile, repairProfile } from "../src/app/profile";
import { BUKSYR, CARS, KASHALOT, SHERSHEN, SKAT } from "../src/game/content/cars";
import { MINE_AFTER_RACES, PRICES, REWARDS, STARTER_CARS } from "../src/game/content/economy";
import { MODULE_IDS } from "../src/game/content/weapons";
import { cupDef } from "../src/game/content/cups";
import { CUP_POINTS, cupTable } from "../src/game/cup";
import { memoryStore } from "./helpers";

const KEY = "breakwater.profile";
const ORDER = ["player", "krab", "yakir", "baklan"];
/** Профиль, у которого есть деньги. */
const rich = (credits: number, store = memoryStore()) => {
  const p = new Profile(store);
  p.data.credits = credits;
  p.save();
  return p;
};

const TIMES = [80.1234, 81.5, 82.25, null];
/** Пройти этап кубка. */
const { tracks: CUP_TRACKS } = cupDef("port");
const stage = (p: Profile, index: number, order = ORDER, id = "cup-1") => p.recordStage(index, { order, times: TIMES, car: p.data.car }, id);
const LAST = [...ORDER].reverse();

describe("награды и цены", () => {
  it("за гонку 150, 120, 100 и 90, первая покупка после двух гонок даже с последнего места", () => {
    const p = new Profile(memoryStore());
    expect(REWARDS.map((_, i) => p.finishRace(i + 1, "terminal-07", null).reward)).toEqual([150, 120, 100, 90]);
    const slow = new Profile(memoryStore());
    slow.finishRace(4, "terminal-07", null);
    slow.finishRace(4, "terminal-07", null);
    expect(slow.data.credits).toBe(180);
    slow.finishRace(4, "terminal-07", null);
    expect(slow.offer).toMatchObject({ kind: "part", price: PRICES.second });
  });

  it("деньги сходятся: каждая покупка списывает ровно свою цену", () => {
    const p = rich(5000);
    expect(p.buyCar(SKAT.id)).toBe(true);
    expect(p.data.credits).toBe(4100);
    expect(p.upgradePart("engine")).toBe(true);
    expect(p.data.credits).toBe(3900);
    expect(p.upgradePart("engine")).toBe(true);
    expect(p.data.credits).toBe(3450);
    expect(p.partPrice("engine")).toBeNull();
    expect(p.upgradePart("engine")).toBe(false);
    expect(p.buyModule("shotgun")).toBe(true);
    expect(p.upgradeModule("shotgun")).toBe(true);
    expect(p.upgradeModule("shotgun")).toBe(true);
    expect(p.data.credits).toBe(3450 - 350 - 200 - 450);
  });

  it("без денег ничего не покупается и ничего не списывается", () => {
    const p = rich(199);
    const before = structuredClone(p.data);
    expect([p.buyCar(SKAT.id), p.buyModule("shotgun"), p.upgradePart("hull"), p.upgradeModule("rocket")]).toEqual([false, false, false, false]);
    expect(p.data).toEqual(before);
  });

  it("второй раз купить то же самое нельзя, чужая машина не выбирается", () => {
    const p = rich(5000);
    p.buyCar(BUKSYR.id);
    expect(p.buyCar(BUKSYR.id)).toBe(false);
    expect(p.data.credits).toBe(4100);
    expect(p.chooseCar(SKAT.id)).toBe(false);
    expect(p.buyCar("tank")).toBe(false);
    expect(p.data.car).toBe(BUKSYR.id);
  });

  it("«Кашалот» есть сразу: покупать его не нужно, а детали стоят как обычно", () => {
    const p = rich(1000);
    expect(p.data.car).toBe(SHERSHEN.id);
    expect(p.ownsCar(KASHALOT.id)).toBe(true);
    expect(p.buyCar(KASHALOT.id)).toBe(false);
    expect(p.chooseCar(KASHALOT.id)).toBe(true);
    expect(p.data.credits).toBe(1000);
    expect(p.upgradePart("engine")).toBe(true);
    expect(p.data.credits).toBe(1000 - PRICES.second);
    p.reset();
    expect(Object.keys(p.data.cars)).toEqual(STARTER_CARS);
    expect(p.data.car).toBe(SHERSHEN.id);
  });

  it("мина открывается сама после второй гонки, купить её нельзя", () => {
    const p = rich(5000);
    expect(p.buyModule("mine")).toBe(false);
    expect(p.fit("mine")).toBe(false);
    for (let i = 1; i <= MINE_AFTER_RACES; i++) expect(p.finishRace(1, "quarry", 40).mine).toBe(i === MINE_AFTER_RACES);
    expect(p.fit("mine")).toBe(true);
    expect(p.setup.loadout.rear.kind).toBe("mine");
  });
});

describe("сохранение", () => {
  it("все покупки и выбор переживают перезапуск", () => {
    const store = memoryStore();
    const p = rich(4000, store);
    p.buyCar(BUKSYR.id);
    p.upgradePart("hull");
    p.buyModule("shotgun");
    p.upgradeModule("shotgun");
    p.upgradeModule("shotgun");
    p.setAlt("shotgun", true);
    p.choosePaint("blue");
    p.chooseTrack("quarry");
    p.finishRace(2, "quarry", 33.3);
    stage(p, 0);
    const again = new Profile(store);
    expect(again.data).toEqual(p.data);
    expect(again.setup.car).toMatchObject({ id: "buksyr", armour: BUKSYR.armour + 8 });
    expect(again.setup.loadout.front).toMatchObject({ kind: "shotgun", range: 18 });
    expect(again.cupRace).toBe(1);
  });

  it("запись прошлого этапа: цвет, ловушка и число заездов переходят в профиль", () => {
    const store = memoryStore({ "breakwater.settings": '{"trap":"mine","paint":"green","races":1,"sound":false}' });
    const p = new Profile(store);
    expect(p.data).toMatchObject({ rear: "mine", paint: "green", credits: 0, car: "shershen" });
    store.data.delete("breakwater.settings");
    expect(new Profile(store).data).toEqual(p.data);
  });

  it("запись, сделанная до «Кашалота»: он появляется сам, остальное не меняется", () => {
    const old = { version: 1, credits: 340, races: 9, car: "skat", cars: { shershen: { engine: 2, tyres: 1, hull: 1 }, skat: { engine: 1, tyres: 3, hull: 1 } }, cupsWon: 1 };
    const p = new Profile(memoryStore({ [KEY]: JSON.stringify(old) }));
    expect(p.data).toMatchObject({ credits: 340, races: 9, car: "skat", cupsWon: 1 });
    expect(p.data.cars).toEqual({ ...old.cars, kashalot: { engine: 1, tyres: 1, hull: 1 } });
    expect(p.chooseCar(KASHALOT.id)).toBe(true);
    expect(p.setup.car).toEqual(KASHALOT);
  });

  it("испорченная запись не ломает игру и откладывается в сторону", () => {
    for (const text of ["", "{", "[1,2]", "null", "7", '"x"']) {
      const store = memoryStore({ [KEY]: text });
      const p = new Profile(store);
      expect(p.data.car).toBe("shershen");
      expect(p.setup.loadout.front.kind).toBe("rocket");
      expect(store.read("breakwater.profile.broken")).toBe(text);
    }
  });

  it("одно испорченное поле не отнимает остальное", () => {
    const fixed = repairProfile({
      credits: "много",
      races: -5,
      car: "skat",
      cars: { skat: { engine: 3, tyres: 9, hull: null }, tank: { engine: 3 }, __proto__: 1 },
      front: "laser",
      rear: "mine",
      modules: { shotgun: { level: 2, alt: true }, rocket: 5 },
      paint: "чорний",
      livery: "port",
      liveries: ["gold"],
      track: "moon",
      cup: { results: [["player", "player", "krab", "yakir"]] },
      best: { quarry: "fast", "dry-dock": 39.5 },
    });
    expect(fixed).toMatchObject({
      credits: 0,
      races: 0,
      car: "skat",
      cars: { shershen: { engine: 1, tyres: 1, hull: 1 }, skat: { engine: 3, tyres: 1, hull: 1 } },
      front: "rocket",
      rear: "oil",
      modules: { rocket: { level: 1, alt: false }, oil: { level: 1, alt: false }, shotgun: { level: 2, alt: false } },
      paint: "yellow",
      livery: "factory",
      liveries: ["factory"],
      track: "terminal-07",
      runs: {},
      best: { "dry-dock": 39.5 },
    });
    expect(Object.keys(fixed.cars)).toEqual([...STARTER_CARS, "skat"]);
  });

  it("хранилище не работает: игра идёт, покупки живут до перезагрузки", () => {
    const dead = { read: () => null, write: () => undefined, remove: () => undefined };
    const p = new Profile(dead);
    p.data.credits = 900;
    expect(p.buyCar(SKAT.id)).toBe(true);
    expect(p.setup.car.id).toBe("skat");
  });

  it("сброс возвращает стартовый комплект", () => {
    const store = memoryStore();
    const p = rich(3000, store);
    p.buyCar(SKAT.id);
    p.reset();
    expect(new Profile(store).data).toMatchObject({ credits: 0, car: SHERSHEN.id, races: 0 });
    expect(p.ownsCar(SKAT.id)).toBe(false);
  });
});

describe("свободный выбор", () => {
  it("всё открыто, ничего не стоит и не трогает обычный прогресс", () => {
    const store = memoryStore();
    rich(500, store);
    const before = store.read(KEY);
    const free = new Profile(store, true);
    expect(CARS.every((c) => free.ownsCar(c.id))).toBe(true);
    expect(MODULE_IDS.every((id) => free.module(id))).toBe(true);
    expect(free.chooseLivery("port")).toBe(true);
    free.chooseCar(SKAT.id);
    for (const want of [2, 3, 1]) {
      expect(free.upgradePart("engine")).toBe(true);
      expect(free.levels().engine).toBe(want);
    }
    expect(free.finishRace(1, "quarry", 30).reward).toBe(0);
    expect(free.data.credits).toBe(0);
    expect(store.read(KEY)).toBe(before);
    expect(new Profile(store).data).toMatchObject({ credits: 500, car: "shershen" });
    expect(new Profile(store, true).data.car).toBe("skat");
  });
});

describe("таблица кубка", () => {
  it("очки 6-4-2-1, при равных выше тот, кто лучше в последней гонке", () => {
    expect(CUP_POINTS).toEqual([6, 4, 2, 1]);
    const rows = cupTable([ORDER, ["krab", "player", "yakir", "baklan"]], ORDER);
    expect(rows.map((r) => [r.id, r.points])).toEqual([["krab", 10], ["player", 10], ["yakir", 4], ["baklan", 2]]);
  });

  it("победа даёт ливрею, поражение нет, итог остаётся в истории", () => {
    const win = new Profile(memoryStore());
    CUP_TRACKS.forEach((_, i) => stage(win, i));
    expect(win.data).toMatchObject({ runs: {}, cupsDone: 1, cupsWon: 1, podiums: 1, liveries: ["factory", "port"] });
    expect(win.data.cups[0]).toMatchObject({ id: "cup-1", rules: 4, points: [18, 12, 6, 3], order: ORDER, prize: "granted", seen: false });
    expect(win.data.cups[0].stages[0]).toEqual({ track: CUP_TRACKS[0], order: ORDER, times: [80.123, 81.5, 82.25, null], car: "shershen" });
    const lose = new Profile(memoryStore());
    CUP_TRACKS.forEach((_, i) => stage(lose, i, LAST));
    expect(lose.data).toMatchObject({ runs: {}, cupsDone: 1, cupsWon: 0, podiums: 0, liveries: ["factory"] });
    expect(lose.data.cups[0].prize).toBeNull();
  });

  it("кубок горизонту: свои трассы и свой приз, портовый при этом ждёт", () => {
    const p = new Profile(memoryStore());
    stage(p, 0);
    const { tracks } = cupDef("horizon");
    p.choosePack("horizon");
    tracks.forEach((_, i) => stage(p, i, ORDER, "h"));
    expect(p.data.cups[0]).toMatchObject({ id: "h", prize: "granted", stages: tracks.map((track) => ({ track })) });
    expect(p.data.liveries).toEqual(["factory", "horizon"]);
    // Начатая серия первого кубка на месте.
    expect(Object.keys(p.data.runs)).toEqual(["port"]);
    expect(p.data.runs.port?.stages).toHaveLength(1);
  });

  it("второй выигранный кубок приза не повторяет", () => {
    const p = new Profile(memoryStore());
    for (const id of ["a", "b"]) CUP_TRACKS.forEach((_, i) => stage(p, i, ORDER, id));
    expect(p.data.cups.map((r) => [r.id, r.prize])).toEqual([["b", "owned"], ["a", "granted"]]);
    expect(p.data).toMatchObject({ cupsDone: 2, cupsWon: 2, liveries: ["factory", "port"] });
  });

  it("этап считается один раз, чужая серия в эту не попадает", () => {
    const p = new Profile(memoryStore());
    expect(stage(p, 0)).toBe(true);
    const before = structuredClone(p.data);
    expect([stage(p, 0), stage(p, 2), stage(p, 1, ORDER, "other"), stage(p, 1, ["player"]), stage(p, 1, ORDER, "не id")]).toEqual([false, false, false, false, false]);
    expect(p.data).toEqual(before);
    stage(p, 1);
    stage(p, 2);
    const done = structuredClone(p.data);
    // Повтор любого этапа законченной серии ничего не меняет и новую не начинает.
    expect([stage(p, 0), stage(p, 2)]).toEqual([false, false]);
    expect(p.data).toEqual(done);
    // Новая серия историю не стирает.
    expect(stage(p, 0, LAST, "cup-2")).toBe(true);
    expect(p.data.cups).toHaveLength(1);
  });

  it("сложность начатого кубка не меняется, а прежний кубок доигрывают на средней", () => {
    const store = memoryStore();
    const p = new Profile(store);
    expect(p.levelFor(false)).toBe("normal");
    p.chooseLevel("hard");
    stage(p, 0);
    p.chooseLevel("easy");
    stage(p, 1);
    expect([p.levelFor(true), p.levelFor(false)]).toEqual(["hard", "easy"]);
    expect(new Profile(store).data).toEqual(p.data);
    // Профиль версии 0.1 сложности не знает: прогресс остаётся, соперники средние.
    const old = new Profile(memoryStore({ [KEY]: JSON.stringify({ version: 1, credits: 70, races: 4, cup: { results: [ORDER] } }) }));
    expect(old.data).toMatchObject({ credits: 70, races: 4, level: "normal", runs: { port: { cup: "port", level: "normal", rules: 3, stages: [{ order: ORDER, times: [] }] } } });
    // Её правила прежние: брошенный этап можно проехать ещё раз.
    expect(old.retireCounts).toBe(false);
    expect(p.retireCounts).toBe(true);
  });

  it("игру закрыли перед итогами: при запуске они ждут, пока их не закроют", () => {
    const store = memoryStore();
    const p = new Profile(store);
    CUP_TRACKS.forEach((_, i) => stage(p, i));
    const again = new Profile(store);
    expect(again.unseenCup).toMatchObject({ id: "cup-1", seen: false });
    expect(again.data).toMatchObject({ runs: {}, cupsWon: 1, cupsDone: 1 });
    const before = structuredClone(again.data);
    expect([again.seeCup("cup-1"), again.seeCup("nope")]).toEqual([true, false]);
    const last = new Profile(store);
    expect(last.unseenCup).toBeNull();
    // Просмотр ни денег, ни машины, ни приза не меняет.
    before.cups[0].seen = true;
    expect(last.data).toEqual(before);
  });

  it("запись до истории: три гонки складываются в кубок, приз выдаётся один раз", () => {
    const store = memoryStore({ [KEY]: JSON.stringify({ version: 1, credits: 70, races: 9, cupsWon: 2, liveries: ["factory", "port"], cup: { results: [ORDER, LAST, ORDER], level: "hard" } }) });
    const p = new Profile(store);
    const [cup] = p.data.cups;
    expect(cup).toMatchObject({ restored: true, ended: 0, rules: 3, level: "hard", order: ORDER, points: [13, 10, 8, 8], prize: "owned" });
    expect(p.data).toMatchObject({ credits: 70, runs: {}, cupsWon: 3, cupsDone: 1 });
    expect(new Profile(store).data).toEqual(p.data);
  });

  it("от прежних кубков остался только счёт: история пустая, ничего не выдумано", () => {
    const p = new Profile(memoryStore({ [KEY]: JSON.stringify({ version: 1, cupsWon: 2 }) }));
    expect(p.data).toMatchObject({ cupsWon: 2, cupsDone: 0, cups: [] });
  });

  it("испорченная история не мешает остальному", () => {
    const p = new Profile(memoryStore());
    CUP_TRACKS.forEach((_, i) => stage(p, i));
    const good = p.data.cups[0];
    const bad = [null, 7, {}, { ...good, points: [1] }, { ...good, order: ["player"] }, { ...good, stages: good.stages.slice(1) }, { ...good, id: "<b>" }];
    const read = repairProfile({ credits: 5, cups: [...bad, good], cup: { id: "x", stages: [{ track: "quarry" }] } });
    expect(read.cups).toEqual([good]);
    expect(read).toMatchObject({ credits: 5, runs: {} });
  });

  it("свободный выбор — тренировка: своя история, без призов", () => {
    const store = memoryStore();
    const free = new Profile(store, true);
    CUP_TRACKS.forEach((_, i) => stage(free, i));
    expect(free.data.cups[0].prize).toBeNull();
    const real = new Profile(store);
    expect(real.data).toMatchObject({ cups: [], cupsDone: 0, cupsWon: 0, liveries: ["factory"] });
    expect(new Profile(store, true).data.cups).toHaveLength(1);
  });

  it("история хранит последние 150 кубков, счётчики помнят все", () => {
    const p = new Profile(memoryStore());
    p.together(() => {
      for (let n = 0; n < CUP_HISTORY + 3; n++) CUP_TRACKS.forEach((_, i) => stage(p, i, ORDER, `c-${n}`));
    });
    expect(p.data.cups).toHaveLength(CUP_HISTORY);
    expect(p.data.cups[0].id).toBe(`c-${CUP_HISTORY + 2}`);
    expect(p.data).toMatchObject({ cupsDone: CUP_HISTORY + 3, cupsWon: CUP_HISTORY + 3 });
  });
});
