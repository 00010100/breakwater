import { beforeAll, describe, expect, it } from "vitest";
import { placeAlert, stageOf } from "../src/app/ui/alerts";
import type { Box } from "../src/app/ui/screen";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { Journal } from "../src/game/journal";
import { Match } from "../src/game/match";
import { harmOf } from "../src/game/render/damage";
import { loadPhysics } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { PILOT, PILOT_FIGHT } from "../tools/journal";
import { track } from "./helpers";

beforeAll(loadPhysics);

describe("Предупреждение о ракете", () => {
  it("ступени: тонкий контур, пульсация с 0,8 с и усиление с 0,35 с", () => {
    const at = (eta: number) => stageOf({ eta, flying: true });
    expect([2, 1.21, 1.2, 0.81, 0.8, 0.36, 0.35, 0].map(at)).toEqual(["far", "far", "near", "near", "soon", "soon", "now", "now"]);
    expect(stageOf({ eta: null, flying: false })).toBe("aim");
  });

  /** Кнопки телефона: слева руль, справа оружие и тормоз. Доли экрана. */
  const guard = { left: { edge: 0.34, top: 0.62 }, right: { edge: 0.74, top: 0.42 } };
  const mark = [22, 14] as const;
  const screens = [[667, 375], [844, 390], [1280, 720]] as const;
  /** Машина в кадре при дистанции камеры 1,40×, 1× и 0,75×. */
  const cars: Box[] = [
    { left: 0.45, right: 0.55, top: 0.62, bottom: 0.8 },
    { left: 0.43, right: 0.57, top: 0.6, bottom: 0.88 },
    { left: 0.4, right: 0.62, top: 0.55, bottom: 0.99 },
  ];

  it("на любом экране и при любой дистанции не закрывает машину и кнопки и остаётся в кадре", () => {
    for (const [w, h] of screens) {
      for (const car of cars) {
        for (let a = 0; a < 12; a++) {
          const dir = { x: Math.sin((a * Math.PI) / 6), y: Math.cos((a * Math.PI) / 6) };
          const box = { left: car.left * w, right: car.right * w, top: car.top * h, bottom: car.bottom * h };
          const { x, y } = placeAlert(box, dir, mark, w, h, guard);
          const name = `${w}×${h}, ${a * 30}°, ${JSON.stringify(car)}`;
          expect(x - 11, name).toBeGreaterThanOrEqual(0);
          expect(x + 11, name).toBeLessThanOrEqual(w);
          expect(y - 7, name).toBeGreaterThanOrEqual(0);
          expect(y + 7, name).toBeLessThanOrEqual(h);
          const onCar = x + 11 > box.left && x - 11 < box.right && y + 7 > box.top && y - 7 < box.bottom;
          expect(onCar, `на машине: ${name}`).toBe(false);
          const under = (y + 7 > guard.left.top * h && x - 11 < guard.left.edge * w) || (y + 7 > guard.right.top * h && x + 11 > guard.right.edge * w);
          expect(under, `под кнопкой: ${name}`).toBe(false);
        }
      }
    }
  });

  it("угроза сзади — под машиной, на 8 пикселей ниже кузова", () => {
    const { x, y } = placeAlert({ left: 300, right: 360, top: 200, bottom: 300 }, { x: 0, y: 1 }, mark, 667, 375, null);
    expect([x, y]).toEqual([330, 315]);
  });
});

describe("Повреждения", () => {
  it("сколы ниже 65%, дым и вмятины ниже 30%, пробой отдельно", () => {
    expect([1, 0.65, 0.64, 0.3, 0.29, 0].map((a) => harmOf(a, false))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(harmOf(1, true)).toBe(3);
  });
});

describe("Журнал отладки", () => {
  it("пишет подборы, ловушки и попадания, а гонку не меняет", () => {
    const run = (journal: Journal | null) => {
      const match = new Match(track, 4, undefined, undefined, { level: "hard" });
      const { sim, player } = match;
      const pilot = new Bot(match.routes, PILOT, seeded(9), PILOT_FIGHT);
      const cmd = createCommands();
      while (sim.time < 110 && sim.racers.some((r) => r.race.finish === null)) {
        if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.field);
        match.step(cmd);
        journal?.step(sim);
      }
      const ends = sim.racers.map((r) => [r.car.x, r.car.y, r.race.finish]);
      sim.dispose();
      return ends;
    };
    const journal = new Journal();
    expect(run(journal)).toEqual(run(null));
    const of = (what: string) => journal.notes.filter((n) => n.what === what);
    const [pickup] = of("pickup");
    expect(Object.keys(pickup)).toEqual(expect.arrayContaining(["how", "row", "place", "gap", "chances", "rolled", "item", "why"]));
    expect(of("trap").length).toBeGreaterThan(3);
    expect(of("trap").some((n) => typeof n.gap === "number")).toBe(true);
    const hits = of("hit");
    expect(hits.length).toBeGreaterThan(2);
    // Скорость через секунду после попадания известна у всех, кроме самых последних.
    expect(hits.filter((n) => n.second !== undefined).length).toBeGreaterThan(hits.length - 3);
  });
});
