import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { STARTER, Match } from "../src/game/match";
import { Meter, wallSeconds } from "../src/game/meter";
import { createCommands } from "../src/game/sim/types";
import { fromBase64, InputReader, InputTape, toBase64 } from "../src/online/inputs";
import { KITS, num } from "./bench";

// Контрольный заезд 0.1: «Термінал 07», «Шершень», зерно 1, без ввода. Запись
// нажатий лежит рядом. На коммите из неё числа совпадают до последнего знака,
// на новых правилах те же нажатия показывают, что изменилось.
//   node tools/run.mjs tools/control.ts          повторить запись
//   node tools/run.mjs tools/control.ts save     записать заново

const FILE = "tools/control-0.1.json";
interface Control {
  commit: string;
  track: string;
  seed: number;
  inputs: string;
  place: number;
  finish: number;
  best: number;
  rivals: number;
}

function ride(track: string, seed: number, inputs: Uint8Array | null) {
  const kit = KITS.find((k) => k.id === track)!;
  const match = new Match(kit.track, seed, STARTER, kit.routes);
  const { sim, player } = match;
  const meter = new Meter(sim);
  const tape = new InputTape();
  const reader = inputs && new InputReader(inputs);
  const idle = createCommands();
  while (player.race.finish === null && sim.time < 600) {
    const cmd = (reader ? reader.next() : null) ?? idle;
    tape.push(cmd);
    match.step(cmd);
    meter.watch([cmd]);
  }
  const rivals = Math.min(...sim.racers.slice(1).map((r) => r.race.best ?? Infinity));
  return { place: sim.placeOf(player), finish: player.race.finish ?? Infinity, best: player.race.best ?? Infinity, rivals, wall: wallSeconds(meter.report(player.id)), inputs: tape.encode() };
}

if (process.argv.includes("save")) {
  const { inputs, wall: _, ...result } = ride("terminal-07", 1, null);
  const commit = process.argv[process.argv.indexOf("save") + 1];
  writeFileSync(FILE, `${JSON.stringify({ commit, track: "terminal-07", seed: 1, inputs: toBase64(inputs), ...result } satisfies Control, null, 2)}\n`);
}
if (!existsSync(FILE)) throw new Error(`Нет записи ${FILE}`);
const was = JSON.parse(readFileSync(FILE, "utf8")) as Control;
const now = ride(was.track, was.seed, fromBase64(was.inputs));
console.log(`Запись ${was.commit}: ${was.place} место, финиш ${num(was.finish)} с, лучший круг ${num(was.best)} с, у ботов ${num(was.rivals)} с`);
console.log(`Сейчас:       ${now.place} место, финиш ${num(now.finish)} с, лучший круг ${num(now.best)} с, у ботов ${num(now.rivals)} с, у борта ${num(now.wall, 1)} с`);
