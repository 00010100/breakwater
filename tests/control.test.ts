import { beforeAll, expect, it } from "vitest";
import { setupOf, type SetupSpec } from "../src/game/content/upgrades";
import { loadPhysics } from "../src/game/sim/sim";
import { fromBase64 } from "../src/online/inputs";
import { replayRace } from "../src/online/replay";
import { roadPrint, SIM_VERSION } from "../src/online/rules";
import control from "./fixtures/control.json";
import { TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

// Расходится — правила гонки поменялись. Если так и задумано, поднимите
// SIM_VERSION и перепишите запись: node tools/run.mjs tools/controlRace.ts
it("контрольная гонка на «Терміналі 07»: ракета в ящик, мина, дрифт и финиш те же до последнего знака", () => {
  const kit = TRACK_KITS.find((k) => k.id === control.track)!;
  expect([control.sim, control.road]).toEqual([SIM_VERSION, roadPrint(kit.track.def)]);
  expect(control.drifts).toBeGreaterThan(0);
  expect(control.run.shots.crates).toBeGreaterThan(0);
  expect(control.run.feats.mines).toBeGreaterThan(0);
  const run = replayRace(kit, control.seed, setupOf(control.spec as SetupSpec), fromBase64(control.inputs), undefined, false, true);
  expect(run).toEqual(control.run);
});
