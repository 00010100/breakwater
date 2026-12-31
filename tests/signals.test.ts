import { beforeAll, describe, expect, it } from "vitest";
import { placeAlert } from "../src/app/ui/alerts";
import { closeness, DangerWatch, pulseOf } from "../src/app/ui/danger";
import type { Box } from "../src/app/ui/screen";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { Journal } from "../src/game/journal";
import { Match } from "../src/game/match";
import { harmOf } from "../src/game/render/damage";
import { loadPhysics } from "../src/game/sim/sim";
import type { Threat } from "../src/game/sim/threats";
import { createCommands } from "../src/game/sim/types";
import { PILOT, PILOT_FIGHT } from "../tools/journal";
import { track } from "./helpers";

beforeAll(loadPhysics);

describe("Предупреждение о ракете", () => {
  it("частота пульса идёт по таблице и не скачет", () => {
    for (const [eta, hz] of [[5, 0.8], [2.4, 0.8], [1.6, 1.2], [0.9, 2], [0.6, 2.5], [0.1, 2.5]]) expect(pulseOf(eta), `${eta} с`).toBeCloseTo(hz, 9);
    for (let eta = 3; eta > 0; eta -= 0.01) {
      const step = pulseOf(eta - 0.01) - pulseOf(eta);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThan(0.03);
    }
    expect([3, 2, 0.6, 0].map(closeness)).toEqual([0, 0, 1, 1]);
  });

  describe("за какой ракетой следит мишень", () => {
    const car = { x: 0, y: 0, heading: 0 };
    const rocket = (id: number, eta: number, y = -30): Threat => ({ id, x: 0, y, flying: true, homing: false, eta });
    const alive = new Set([1, 2]);
    const FRAME = 1 / 60;

    it("за ближайшей по времени, вторую считает, прицел без выстрела не показывает", () => {
      const watch = new DangerWatch();
      const aim: Threat = { id: null, x: 0, y: -20, flying: false, homing: false, eta: null };
      expect(watch.update([aim], alive, car, FRAME)).toBeNull();
      expect(watch.update([rocket(1, 0.5), rocket(2, 1.8), aim], alive, car, FRAME)).toMatchObject({ id: 1, eta: 0.5, count: 2, ahead: false });
    });

    it("пульс не начинается заново ни от частоты, ни от другой ракеты", () => {
      const watch = new DangerWatch();
      let before = 0;
      for (let i = 0; i < 200; i++) {
        const { phase } = watch.update([rocket(i < 100 ? 1 : 2, 2.5 - (i % 100) / 45)], alive, car, FRAME)!;
        const step = (phase - before + 1) % 1;
        expect(step).toBeLessThan(2.5 * FRAME + 1e-9);
        expect(step).toBeGreaterThan(0.8 * FRAME - 1e-9);
        before = phase;
      }
    });

    it("сбитая ракета убирает мишень сразу, а дрогнувший прогноз — нет", () => {
      const watch = new DangerWatch();
      watch.update([rocket(1, 1)], alive, car, FRAME);
      expect(watch.update([], alive, car, FRAME)).toMatchObject({ id: 1 });
      expect(watch.update([], new Set(), car, FRAME)).toBeNull();
      watch.update([rocket(1, 1)], alive, car, FRAME);
      let frames = 0;
      while (watch.update([], alive, car, FRAME)) frames += 1;
      expect(frames).toBeLessThan(6);
    });

    it("ракета спереди переводит мишень вперёд и не прыгает на границе", () => {
      const watch = new DangerWatch();
      const at = (x: number, y: number) => watch.update([{ ...rocket(1, 1), x, y }], alive, car, FRAME)!.ahead;
      expect(at(0, 30)).toBe(true);
      expect(at(30, 0)).toBe(true);
      expect(at(30, -10)).toBe(false);
      expect(at(30, 3)).toBe(false);
      expect(at(5, 30)).toBe(true);
    });
  });

  /** Кнопки телефона: слева руль, справа оружие и тормоз. Доли экрана. */
  const guard = { left: { edge: 0.34, top: 0.62 }, right: { edge: 0.74, top: 0.42 } };
  const mark = 24;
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
          expect(x - 12, name).toBeGreaterThanOrEqual(0);
          expect(x + 12, name).toBeLessThanOrEqual(w);
          expect(y - 12, name).toBeGreaterThanOrEqual(0);
          expect(y + 12, name).toBeLessThanOrEqual(h);
          const onCar = x + 12 > box.left && x - 12 < box.right && y + 12 > box.top && y - 12 < box.bottom;
          expect(onCar, `на машине: ${name}`).toBe(false);
          const under = (y + 12 > guard.left.top * h && x - 12 < guard.left.edge * w) || (y + 12 > guard.right.top * h && x + 12 > guard.right.edge * w);
          expect(under, `под кнопкой: ${name}`).toBe(false);
        }
      }
    }
  });

  it("у заднего бампера — под машиной, на 10 пикселей ниже кузова", () => {
    const { x, y } = placeAlert({ left: 300, right: 360, top: 200, bottom: 300 }, { x: 0, y: 1 }, mark, 667, 375, null);
    expect([x, y]).toEqual([330, 322]);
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
