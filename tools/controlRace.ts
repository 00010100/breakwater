import { mkdirSync, writeFileSync } from "node:fs";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { DRIFT_SPOTS } from "../src/game/content/driftSpots";
import { AUTOPILOT, type BotFight } from "../src/game/content/rivals";
import { type SetupSpec, setupOf } from "../src/game/content/upgrades";
import { Match } from "../src/game/match";
import { createCommands } from "../src/game/sim/types";
import { InputTape, toBase64 } from "../src/online/inputs";
import { replayRace } from "../src/online/replay";
import { roadPrint, SIM_VERSION } from "../src/online/rules";
import { KITS } from "./bench";

// Контрольная гонка: «Термінал 07», ракета берёт ящик, мина ловит соперника,
// занос доходит до ускорения, машина финиширует. Тест повторяет её по записи
// нажатий, и правила не меняются незаметно. Переписать после смены правил:
// node tools/run.mjs tools/controlRace.ts

const FILE = "tests/fixtures/control.json";
const spec: SetupSpec = { car: "shershen", levels: { engine: 1, tyres: 1, hull: 1 }, front: "rocket", rear: "mine", modules: { rocket: { level: 1, alt: false }, mine: { level: 1, alt: false } } };
const fight: BotFight = { front: "rocket", trap: "mine", aim: 0.3, straightOnly: false, reserve: 0, tail: 2, recharge: 0, notice: 0.9 };
const [kit] = KITS;

for (let seed = 1; seed < 400; seed++) {
  const match = new Match(kit.track, seed, setupOf(spec), kit.routes, { drift: true });
  const { sim, player } = match;
  const bot = new Bot(kit.routes, { ...AUTOPILOT, drift: DRIFT_SPOTS["terminal-07"] }, seeded(seed), fight);
  const tape = new InputTape();
  const cmd = createCommands();
  let drifts = 0;
  while (player.race.finish === null && sim.time < 200) {
    if (sim.countdown === 0) bot.drive(player, sim.racers, cmd, sim.field);
    tape.push(cmd);
    const before = player.drift.boost;
    match.step(cmd);
    if (player.drift.boost > before) drifts += 1;
  }
  sim.dispose();
  const inputs = tape.encode();
  const run = replayRace(kit, seed, setupOf(spec), inputs, undefined, false, true);
  if (!run || drifts === 0 || run.shots.crates === 0 || run.shots.hit === 0 || run.feats.mines === 0) continue;
  mkdirSync("tests/fixtures", { recursive: true });
  writeFileSync(FILE, `${JSON.stringify({ track: kit.id, road: roadPrint(kit.track.def), sim: SIM_VERSION, seed, spec, drifts, run, inputs: toBase64(inputs) }, null, 2)}\n`);
  console.log(`Зерно ${seed}: ${JSON.stringify(run)}`);
  break;
}
