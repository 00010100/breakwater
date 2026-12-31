import { beforeAll, describe, expect, it } from "vitest";
import { DriftLesson } from "../src/app/driftLesson";
import { SHERSHEN } from "../src/game/content/cars";
import { spotsFor } from "../src/game/content/driftSpots";
import { Bot } from "../src/game/ai/bot";
import { buildRoutes } from "../src/game/ai/route";
import { seeded } from "../src/game/ai/random";
import { loadPhysics } from "../src/game/sim/sim";
import { type Commands, createCommands } from "../src/game/sim/types";
import { PILOT, PILOT_FIGHT } from "../tools/journal";
import { track } from "./helpers";

beforeAll(loadPhysics);
const [spot] = spotsFor("terminal-07", "plain");

/** Проехать одну попытку: до поворота ведёт бот, у поворота вмешивается ученик. */
function attempt(pupil: (cmd: Commands, past: number, lesson: DriftLesson) => void) {
  const lesson = new DriftLesson(track, SHERSHEN, "yellow", spot);
  const { player, sim } = lesson.race;
  const bot = new Bot(buildRoutes(track), PILOT, seeded(1), PILOT_FIGHT);
  const words: string[] = [];
  const cmd = createCommands();
  for (let i = 0; i < 60 * 20; i++) {
    Object.assign(cmd, createCommands());
    if (sim.countdown === 0) bot.drive(player, sim.racers, cmd, sim.field);
    cmd.brake = false;
    pupil(cmd, player.location.progress - spot.at, lesson);
    lesson.step(cmd);
    if (words.at(-1) !== lesson.word.text) words.push(lesson.word.text);
    if (lesson.restarted) break;
  }
  const end = { words, tone: lesson.word.tone, restarted: lesson.restarted, at: player.location.progress };
  lesson.dispose();
  return end;
}
/** Занос по учебнику: руль в поворот, короткий тормоз, держать, выровнять. */
const drift = (tap: number, hold: number, wheel = spot.way) => {
  let since = -1;
  return (cmd: Commands, past: number): void => {
    if (past < 0 || past > 80) return;
    since += 1;
    if (since > hold) return;
    cmd.steer = since < 8 ? wheel : wheel * 0.9;
    cmd.brake = since < tap;
  };
};

describe("урок дрифта", () => {
  it("ведёт к повороту, говорит «зараз», хвалит и возвращает к началу", () => {
    const { words, restarted, at } = attempt(drift(8, 60));
    expect(words[0]).toMatch(/^Попереду поворот ліворуч/);
    expect(words).toContain("Зараз: кермо ліворуч і коротко гальмо");
    expect(words.some((w) => /^(Є прискорення!|Ідеальний дрифт!)/.test(w)), words.join("\n")).toBe(true);
    expect(restarted).toBe(true);
    expect(at).toBeLessThan(spot.at - 90);
  });

  it("называет причину: не тормозил, тормозил долго, руль прямо, рано выровнял", () => {
    const last = (pupil: Parameters<typeof attempt>[0]) => attempt(pupil).words.at(-2);
    expect(last(drift(10, 90))).toMatch(/^Зачепив борт/);
    expect(last(() => undefined)).toMatch(/^Гальма не було/);
    expect(last(drift(30, 40))).toMatch(/^Гальмо довше/);
    expect(last(drift(8, 40, 0 as 1))).toMatch(/^Спершу поверни кермо/);
    expect(last(drift(8, 24))).toMatch(/^Зарано вирівняв/);
  });
});
