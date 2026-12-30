import { describe, expect, it } from "vitest";
import { Profile, repairProfile } from "../src/app/profile";
import { BUKSYR, CARS, KASHALOT, SHERSHEN, SKAT } from "../src/game/content/cars";
import { MINE_AFTER_RACES, PRICES, REWARDS, STARTER_CARS } from "../src/game/content/economy";
import { MODULE_IDS } from "../src/game/content/weapons";
import { CUP_POINTS, CUP_TRACKS, cupTable } from "../src/game/cup";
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
    p.recordCup(0, ORDER);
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
      cup: null,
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

  it("победа даёт ливрею, поражение нет, пройденный кубок закрывается", () => {
    const win = new Profile(memoryStore());
    CUP_TRACKS.forEach((_, i) => win.recordCup(i, ORDER));
    win.settleCup();
    win.settleCup();
    expect(win.data).toMatchObject({ cup: null, cupsWon: 1, liveries: ["factory", "port"] });
    const lose = new Profile(memoryStore());
    CUP_TRACKS.forEach((_, i) => lose.recordCup(i, [...ORDER].reverse()));
    lose.settleCup();
    expect(lose.data).toMatchObject({ cup: null, cupsWon: 0, liveries: ["factory"] });
  });

  it("сложность начатого кубка не меняется, а прежний кубок доигрывают на средней", () => {
    const store = memoryStore();
    const p = new Profile(store);
    expect(p.levelFor(false)).toBe("normal");
    p.chooseLevel("hard");
    p.recordCup(0, ORDER);
    p.chooseLevel("easy");
    p.recordCup(1, ORDER);
    expect([p.levelFor(true), p.levelFor(false)]).toEqual(["hard", "easy"]);
    expect(new Profile(store).data).toEqual(p.data);
    // Профиль версии 0.1 сложности не знает: прогресс остаётся, соперники средние.
    const old = new Profile(memoryStore({ [KEY]: JSON.stringify({ version: 1, credits: 70, races: 4, cup: { results: [ORDER] } }) }));
    expect(old.data).toMatchObject({ credits: 70, races: 4, level: "normal", cup: { results: [ORDER], level: "normal" } });
  });

  it("игру закрыли на итогах последней гонки: победа засчитана при запуске", () => {
    const store = memoryStore();
    const p = new Profile(store);
    CUP_TRACKS.forEach((_, i) => p.recordCup(i, ORDER));
    expect(new Profile(store).data).toMatchObject({ cup: null, cupsWon: 1 });
  });
});
