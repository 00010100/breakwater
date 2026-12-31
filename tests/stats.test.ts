import { describe, expect, it } from "vitest";
import { formatGapMs, formatMs, formatTime } from "../src/app/ui/format";
import { bestText, lapsText, shareText, shotsMore, shotsText } from "../src/app/ui/words";
import { countFeats, countShots, noFeats, noShots } from "../src/game/shots";
import type { SimEvent, WorldEvent } from "../src/game/sim/types";
import { lapLine, toMs } from "../src/online/laps";

const lap = (time: number, eased = false, returns = 0) => ({ time, eased, returns, splits: [] }) as unknown as Parameters<typeof lapLine>[0];

describe("время и отрывы", () => {
  it("секунды заезда и миллисекунды сервера показываются одинаково", () => {
    // Такое время экран показывал как …,53, а сервер как …,54.
    expect(formatTime(101.5399999)).toBe("1:41,54");
    for (let i = 0; i < 5000; i++) {
      const seconds = 58 + (i * 7919.37) % 47;
      expect(formatTime(seconds)).toBe(formatMs(toMs(seconds)));
    }
  });

  it("отрыв равен разнице времён, которые видно в таблице", () => {
    expect([formatMs(101_133), formatMs(101_538), formatGapMs(101_538, 101_133)]).toEqual(["1:41,13", "1:41,53", "+0,40"]);
    expect(formatGapMs(214_430, 100_000)).toBe("+1:54,43");
  });
});

describe("круги заезда", () => {
  // Заезд из документа: второй круг быстрее всех, но соперники к нему уже финишировали.
  const laps = [lap(71.6), lap(61.46, true), lap(75.02, true, 1)].map(lapLine);

  it("самый быстрый и зачётный круг — разные строки, и у каждого круга своя причина", () => {
    expect(bestText(laps)).toBe("Найшвидше коло заїзду 1:01,46 · Залікове коло 1:11,60");
    expect(lapsText(laps)).toEqual([
      "Коло 1: 1:11,60 · у заліку",
      "Коло 2: 1:01,46 · поза заліком після фінішу суперників",
      "Коло 3: 1:15,02 · поза заліком після фінішу суперників · повернень на трасу: 1",
    ]);
  });

  it("совпали — одна строка, зачётных нет — прочерк", () => {
    expect(bestText(laps.slice(0, 1))).toBe("Найшвидше коло 1:11,60");
    expect(bestText(laps.slice(1))).toBe("Найшвидше коло заїзду 1:01,46 · Залікове коло –");
    expect(bestText([])).toBe("");
  });
});

describe("выстрелы", () => {
  const blast = (hit: boolean, wall = false): WorldEvent => ({ type: "blast", x: 0, y: 0, by: "me", cause: "rocket", hit, ...(wall && { wall: true }) });
  const launch: WorldEvent = { type: "launch", x: 0, y: 0, by: "me" } as WorldEvent;
  const crate = { type: "crate", x: 0, y: 0, by: "me", how: "rocket" } as WorldEvent;
  const scored = (cause: "rocket" | "interceptor" | "emp", result = "hit"): SimEvent => ({ type: "scored", target: "a", cause, result, damage: 50 }) as SimEvent;

  it("11 выстрелов, одна машина и два ящика: польза 27 %, точность 1 из 9", () => {
    const shots = noShots();
    for (let i = 0; i < 11; i++) countShots(shots, "me", [], [launch]);
    countShots(shots, "me", [scored("rocket")], [blast(true)]);
    for (let i = 0; i < 2; i++) countShots(shots, "me", [], [crate]);
    for (let i = 0; i < 8; i++) countShots(shots, "me", [], [blast(false, i < 5)]);
    expect(shots).toEqual({ ...noShots(), fired: 11, hit: 1, crates: 2, walls: 5, spent: 3, damage: 50 });
    expect(shotsText(shots)).toBe("Постріли: 11 · корисні 3/11 (27 %) · знято 50 броні");
    expect(shotsMore(shots)).toEqual(["Куди влучили: у машини 1 · у ящики 2 · у стіну 5 · повз 3", "Бойова точність: 1/9 (11 %), без 2 по ящиках"]);
  });

  it("делить не на что — прочерк", () => {
    expect(shareText(0, 0)).toBe("–");
    expect(shotsText(noShots())).toBe("");
    expect(shotsMore({ ...noShots(), fired: 2, crates: 2 })[1]).toBe("Бойова точність: –, без 2 по ящиках");
  });

  it("перехватчик из третьего слота считается отдельно от ракет", () => {
    const [shots, feats] = [noShots(), noFeats()];
    const world: WorldEvent[] = [{ type: "use", x: 0, y: 0, by: "me", item: "interceptor" } as WorldEvent];
    countShots(shots, "me", [scored("interceptor")], world);
    countFeats(feats, "me", [scored("interceptor"), scored("emp")], world);
    expect(shots).toEqual(noShots());
    expect(feats).toMatchObject({ used: 1, seekers: 1, sought: 1, shocked: 1 });
  });
});
