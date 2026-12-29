import { beforeAll, describe, expect, it } from "vitest";
import { duoOptions, inviteFrom, inviteLink, withInvite } from "../src/app/online/invite";
import { TrialRide } from "../src/app/trialRide";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { carOf } from "../src/game/content/cars";
import { PAINTS, paintOf } from "../src/game/content/paints";
import { AUTOPILOT } from "../src/game/content/rivals";
import { loadPhysics, SIM_DT } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { toBase64 } from "../src/online/inputs";
import type { GhostData } from "../src/online/protocol";
import { replayTrial } from "../src/online/replay";
import { TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

describe("ссылка на вызов", () => {
  it("читается из адреса и из Telegram", () => {
    expect(inviteFrom("?c=AB12CD34")).toEqual({ kind: "duel", id: "AB12CD34" });
    expect(inviteFrom("?x=1&r=ab12")).toEqual({ kind: "room", id: "AB12" });
    expect(inviteFrom("", "c_AB12CD34")).toEqual({ kind: "duel", id: "AB12CD34" });
    expect(inviteFrom("", "r_AB12")).toEqual({ kind: "room", id: "AB12" });
  });

  it("мусор в адресе не считается приглашением", () => {
    for (const bad of ["", "?c=", "?c=../../me", "?c=%3Cscript%3E", "?c=AB", `?c=${"A".repeat(40)}`]) expect(inviteFrom(bad), bad).toBeNull();
    expect(inviteFrom("", "hello")).toBeNull();
  });

  it("ведёт туда, где игра открыта сейчас", () => {
    const at = { origin: "http://192.168.0.5:5173", pathname: "/" };
    const link = inviteLink({ kind: "duel", id: "AB12CD34" }, at);
    expect(link).toBe("http://192.168.0.5:5173/?c=AB12CD34");
    expect(inviteFrom(new URL(link).search)).toEqual({ kind: "duel", id: "AB12CD34" });
  });
});

describe("адрес страницы", () => {
  it("помнит приглашение и не теряет остального", () => {
    const at = "http://localhost:5173/?lag=180&c=AB12CD34#tgWebAppData=x";
    const next = withInvite({ kind: "room", id: "QWERTY" }, at);
    expect(next).toBe("http://localhost:5173/?lag=180&r=QWERTY#tgWebAppData=x");
    expect(withInvite(null, next)).toBe("http://localhost:5173/?lag=180#tgWebAppData=x");
    expect(withInvite(null, "http://localhost:5173/?r=QWERTY")).toBe("http://localhost:5173/");
  });
});

describe("заезд на время", () => {
  const terms = { track: TRACK_KITS[0].id, car: "shershen", levels: { engine: 1, tyres: 1, hull: 1 } } as const;
  const drive = (ghost: GhostData | null, pace: number, each?: (t: TrialRide) => void) => {
    const trial = new TrialRide(TRACK_KITS[0], terms, PAINTS[0].id, ghost);
    const bot = new Bot(TRACK_KITS[0].routes, { ...AUTOPILOT, pace }, seeded(4));
    const cmd = createCommands();
    // Едем и после финиша: лишнее в запись попасть не должно.
    for (let after = 0; after < 120; after += trial.record ? 1 : 0) {
      if (trial.race.sim.countdown === 0) bot.drive(trial.race.player, trial.race.sim.racers, cmd);
      trial.step(cmd);
      each?.(trial);
    }
    trial.dispose();
    return trial.record!;
  };

  it("призрак проезжает записанный путь, ни на что не влияя", () => {
    const path: { x: number; y: number; t: number }[] = [];
    const first = drive(null, 0.7, ({ race: { player } }) => {
      if (player.race.time > 0 && player.race.finish === null) path.push({ x: player.car.x, y: player.car.y, t: player.race.time });
    });
    const run = replayTrial(TRACK_KITS[0], carOf("shershen"), first.inputs)!;
    expect(run.finish).toBe(first.time);

    const ghost: GhostData = { name: "Оля", time: run.finish, paint: PAINTS[0].id, splits: run.splits, me: false, points: toBase64(run.ghost) };
    let worst = 0;
    const second = drive(ghost, 0.9, (trial) => {
      const { time, finish } = trial.race.player.race;
      const pose = trial.ghostAt(1);
      const at = path[Math.round(time / SIM_DT) - 1];
      if (!at || finish !== null || !pose) return;
      worst = Math.max(worst, Math.hypot(pose.x - at.x, pose.y - at.y));
    });
    expect(worst).toBeLessThan(0.12);
    expect(second.time).toBe(drive(null, 0.9).time);
  });

  it("цвет призрака не совпадает с цветом игрока", () => {
    for (const paint of PAINTS) {
      const ghost: GhostData = { name: "Оля", time: 90, paint: paint.id, splits: [], me: false, points: "" };
      const trial = new TrialRide(TRACK_KITS[0], terms, PAINTS[0].id, { ...ghost, points: toBase64(new Uint8Array(14)) });
      expect(trial.rival!.color).not.toBe(paintOf(PAINTS[0].id).color);
      trial.dispose();
    }
  });
});

describe("параметры проверки в адресе", () => {
  it("читаются, а мусор не мешает", () => {
    expect(duoOptions("?r=AB12&lag=180&rivals=past")).toEqual({ lag: 180, view: "past" });
    for (const bad of ["", "?lag=-5", "?lag=abc&rivals=1"]) expect(duoOptions(bad)).toEqual({ lag: 0, view: "now" });
    expect(duoOptions("?lag=99999").lag).toBe(2000);
  });
});
