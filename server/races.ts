import { randomInt } from "node:crypto";
import type { LevelId } from "../src/game/content/rivals";
import type { TrackId } from "../src/game/content/tracks";
import type { SetupSpec } from "../src/game/content/upgrades";
import { SIM_DT } from "../src/game/sim/sim";
import type { RaceReward, RaceTicket } from "../src/online/protocol";
import type { RaceRun } from "../src/online/replay";
import { SIM_VERSION } from "../src/online/rules";
import { Profile } from "../src/app/profile";
import { type Db, transaction } from "./db";
import { Refused } from "./errors";
import type { Judge } from "./judge";
import { changeProfile, readProfile } from "./profiles";

interface RaceRow {
  track: TrackId;
  level: LevelId;
  /** Версия физики, на которой началась гонка. */
  sim: number;
  round: number | null;
  seed: number;
  setup: SetupSpec;
  seconds: number;
  result: { place: number; reward: number } | null;
}

/** Часы игрока и сервера идут чуть по-разному, а запрос летит не мгновенно. */
const CLOCK_SLACK = 1.02;

/** Выдать билет: сервер сам выбирает зерно и запоминает, на чём игрок едет. */
export async function startRace(db: Db, accountId: string, track: TrackId | null): Promise<RaceTicket> {
  const { data } = await readProfile(db, accountId);
  const profile = Profile.of(data);
  // null — следующая гонка кубка.
  const round = track === null ? profile.cupRace : null;
  const where = track ?? profile.cupTrack;
  const level = profile.levelFor(round !== null);
  const seed = randomInt(1, 2 ** 31);
  const { rows } = await db.query<{ id: string }>(
    "insert into races (account_id, track, level, sim, round, seed, setup) values ($1, $2, $3, $4, $5, $6, $7) returning id",
    [accountId, where, level, SIM_VERSION, round, seed, profile.spec],
  );
  return { id: rows[0].id, seed, track: where, level };
}

const SELECT = "select track, level, sim, round, seed, setup, extract(epoch from now() - started_at)::float8 as seconds, result from races where id = $1 and account_id = $2";

/**
 * Гонка закончена. Место считает сервер, повторяя её по нажатиям. Второй раз
 * та же гонка ничего не платит, а возвращает прежний ответ.
 */
export async function finishRace(db: Db, judge: Judge, accountId: string, raceId: string, inputs: Uint8Array): Promise<RaceReward> {
  const { rows } = await db.query<RaceRow>(SELECT, [raceId, accountId]);
  if (rows.length === 0) throw new Refused("not-found");
  const [race] = rows;
  if (race.result) return { ...race.result, profile: await readProfile(db, accountId) };
  // Гонку проехали на прежней физике: новый сервер повторил бы её иначе.
  if (race.sim !== SIM_VERSION) throw new Refused("old-rules");

  const run: RaceRun | null = await judge.run({ kind: "race", track: race.track, level: race.level, seed: race.seed, setup: race.setup, inputs });
  if (!run) throw new Refused("bad-run");
  // Проехать полторы минуты за десять секунд нельзя.
  if (run.ticks * SIM_DT > race.seconds * CLOCK_SLACK + 1) throw new Refused("bad-run");

  return transaction(db, async (q) => {
    const again = await q.query<RaceRow>(`${SELECT} for update`, [raceId, accountId]);
    const { result: known } = again.rows[0];
    if (known) return { ...known, profile: await readProfile(q, accountId) };
    const { profile, result } = await changeProfile(q, accountId, { reason: "race", raceId }, (p) => {
      if (race.round !== null) {
        // Эту гонку кубка уже закончили по другому билету.
        if (race.round !== p.cupRace) throw new Refused("refused");
        p.recordCup(race.round, run.order, race.level);
      }
      return { place: run.place, reward: p.finishRace(run.place, race.track, run.best).reward };
    });
    await q.query("update races set result = $2 where id = $1", [raceId, { ...result, finish: run.finish, best: run.best, order: run.order }]);
    return { ...result, profile };
  });
}
