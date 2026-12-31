import { buildRoutes } from "../src/game/ai/route";
import type { CarId } from "../src/game/content/cars";
import { carOf } from "../src/game/content/cars";
import type { LevelId } from "../src/game/content/rivals";
import { type TrackId, trackInfo, TRACKS } from "../src/game/content/tracks";
import { type CarLevels, type SetupSpec, setupOf, tuneCar } from "../src/game/content/upgrades";
import { loadPhysics } from "../src/game/sim/sim";
import { buildTrack } from "../src/game/sim/track";
import { type Kit, type RaceRun, replayRace, replayTrial, type TrialRun } from "../src/online/replay";

/** Повторить гонку с ботами или испытание. */
export type Job =
  | { kind: "race"; track: TrackId; level: LevelId; seed: number; setup: SetupSpec; drift: boolean; inputs: Uint8Array; retired: boolean }
  | { kind: "trial"; track: TrackId; car: CarId; levels: CarLevels; inputs: Uint8Array };
export type JobResult<J extends Job = Job> = J extends { kind: "race" } ? RaceRun : TrialRun;

const kits = new Map<TrackId, Promise<Kit>>();

/** Дорога и линии ботов: собираются один раз. */
export function kitOf(id: TrackId): Promise<Kit> {
  let kit = kits.get(id);
  if (!kit) {
    kit = trackInfo(id)
      .load()
      .then((def) => {
        const track = buildTrack(def);
        return { track, routes: buildRoutes(track) };
      });
    kits.set(id, kit);
  }
  return kit;
}

const ready = new Map<TrackId, Kit>();

/** Собрать все трассы заранее: первая комната на каждой не должна останавливать чужие гонки. */
export async function loadKits(): Promise<void> {
  await loadPhysics();
  await Promise.all(TRACKS.map(async ({ id }) => ready.set(id, await kitOf(id))));
}

/** Собранная трасса. Только после loadKits. */
export const readyKit = (id: TrackId): Kit => ready.get(id)!;

/** null — запись не читается или машина не доехала. */
export async function runJob<J extends Job>(job: J): Promise<JobResult<J> | null> {
  await loadPhysics();
  const kit = await kitOf(job.track);
  try {
    return (
      job.kind === "race"
        ? replayRace(kit, job.seed, setupOf(job.setup), job.inputs, job.level, job.retired, job.drift)
        : replayTrial(kit, tuneCar(carOf(job.car), job.levels), job.inputs)
    ) as JobResult<J> | null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
