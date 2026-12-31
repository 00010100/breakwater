import { describe, expect, it } from "vitest";
import { validateTrack } from "../src/game/content/validate";
import { RaceRules } from "../src/game/sim/race";
import { locate, MAIN, pathOf } from "../src/game/sim/track";
import type { SimEvent } from "../src/game/sim/types";
import { track } from "./helpers";

describe("Термінал 07", () => {
  it("проходит проверку: стены не пересекаются, дорога свободна, ворота по порядку", () => {
    expect(validateTrack(track)).toEqual([]);
  });

  it("длина около 720 м, ширина 12–16 м, короткая ветка от 9 м", () => {
    expect(track.main.length).toBeGreaterThan(690);
    expect(track.main.length).toBeLessThan(750);
    track.main.samples.forEach((p, i) => {
      const s = i * track.main.step;
      const inFork = s > 350 && s < 505;
      expect(p.halfWidth * 2).toBeGreaterThanOrEqual(inFork ? 8.9 : 11.9);
      expect(p.halfWidth * 2).toBeLessThanOrEqual(16.1);
    });
  });

  it("обе ветки приводят прогресс к одному отрезку", () => {
    const branch = track.branches[0];
    const start = branch.path.at(40);
    const mid = branch.path.at(branch.path.length / 2);
    const a = locate(track, start.x, start.y);
    const b = locate(track, mid.x, mid.y);
    expect(b.path).toBe(branch.id);
    expect(b.progress).toBeCloseTo((branch.from + branch.to) / 2, 0);
    expect(a.progress).toBeLessThan(b.progress);
  });
});

/** Провести точку по центру пути без физики. */
function walk(rules: RaceRules, from: number, to: number, route = MAIN): SimEvent[] {
  const events: SimEvent[] = [];
  const branch = track.branches.find((b) => b.id === route);
  const at = (s: number) => {
    const m = track.main.wrap(s);
    if (branch && m > branch.from && m < branch.to) {
      const k = (m - branch.from) / (branch.to - branch.from);
      return branch.path.at(k * branch.path.length);
    }
    return track.main.at(s);
  };
  const dir = Math.sign(to - from);
  let prev = at(from);
  for (let s = from + dir * 0.5; dir * (to - s) >= 0; s += dir * 0.5) {
    const next = at(s);
    rules.update(prev, next, locate(track, next.x, next.y), 1 / 60, events);
    prev = next;
  }
  return events;
}

const laps = (rules: RaceRules) => rules.state.laps.length;

describe("круги", () => {
  const L = track.main.length;

  it("засчитывает круг по любой ветке", () => {
    for (const route of [MAIN, ...track.branches.map((b) => b.id)]) {
      const rules = new RaceRules(track);
      walk(rules, -10, 3 * L + 5, route);
      expect(laps(rules)).toBe(3);
      expect(rules.state.lap).toBe(4);
    }
  });

  it("не засчитывает финиш, пересечённый задом наперёд и снова вперёд", () => {
    const rules = new RaceRules(track);
    walk(rules, -10, 5);
    expect(rules.state.lap).toBe(1);
    for (let i = 0; i < 5; i++) {
      walk(rules, 5, -5);
      walk(rules, -5, 5);
    }
    expect(laps(rules)).toBe(0);
    expect(rules.state.lap).toBe(1);
  });

  it("не засчитывает круг, пройденный против движения", () => {
    const rules = new RaceRules(track);
    walk(rules, -10, 5);
    walk(rules, 5, -2 * L);
    expect(laps(rules)).toBe(0);
  });

  it("не засчитывает круг, если вернуться к финишу с середины трассы", () => {
    const rules = new RaceRules(track);
    walk(rules, -10, 300);
    walk(rules, 300, -5);
    walk(rules, -5, 5);
    expect(laps(rules)).toBe(0);
    // Дальше круг всё ещё можно закончить честно.
    walk(rules, 5, L + 5);
    expect(laps(rules)).toBe(1);
  });

  it("полоса подзарядки срабатывает один раз за круг", () => {
    const rules = new RaceRules(track);
    const strip = track.strips.find((s) => s.path !== MAIN)!;
    walk(rules, -10, 5);
    const events = walk(rules, 5, L + 5, strip.path);
    expect(events.filter((e) => e.type === "strip")).toEqual([{ type: "strip", id: strip.id }]);
    const again = walk(rules, L + 5, 2 * L + 5, strip.path);
    expect(again.filter((e) => e.type === "strip")).toHaveLength(1);
    expect(pathOf(track, strip.path)).not.toBe(track.main);
  });
});
