import { randomInt } from "node:crypto";
import { type CupId, cupDef } from "../src/game/content/cups";
import { type LevelId, PLAYER } from "../src/game/content/rivals";
import type { TrackId } from "../src/game/content/tracks";
import type { SetupSpec } from "../src/game/content/upgrades";
import { SIM_DT } from "../src/game/sim/sim";
import type { RaceReward, RaceTicket } from "../src/online/protocol";
import type { RaceRun } from "../src/online/replay";
import { roadPrint, SIM_VERSION } from "../src/online/rules";
import { toMs } from "../src/online/laps";
import { Profile } from "../src/app/profile";
import { retireCounts } from "../src/game/cup";
import { type Db, transaction } from "./db";
import { Refused } from "./errors";
import { kitOf } from "./jobs";
import type { Judge } from "./judge";
import { changeProfile, readProfile } from "./profiles";
import { type Participant, writeParticipants } from "./results";

interface RaceRow {
  track: TrackId;
  level: LevelId;
  /** Версия физики, на которой началась гонка. */
  sim: number;
  round: number | null;
  cup: CupId | null;
  /** Отпечаток дороги, на которой выдали билет. У гонок до 0.5 его нет. */
  road: string | null;
  seed: number;
  setup: RaceSetup;
  seconds: number;
  result: { place: number; reward: number } | null;
}

/** На чём игрок едет и в какую серию идёт гонка. */
type RaceSetup = SetupSpec & {
  /** Номер начатой серии. null — эта гонка его и начнёт. У обычной гонки поля нет. */
  cup?: string | null;
  /** Гонка с дрифтом. */
  drift?: boolean;
};

/** Часы игрока и сервера идут чуть по-разному, а запрос летит не мгновенно. */
const CLOCK_SLACK = 1.02;

/** Куда игрок едет: на трассу или в следующую гонку кубка. */
export type RaceGoal = { track: TrackId } | { cup: CupId };

/** Выдать билет: сервер сам выбирает зерно и запоминает, на чём игрок едет. */
export async function startRace(db: Db, accountId: string, goal: RaceGoal, drift = false): Promise<RaceTicket> {
  const { data } = await readProfile(db, accountId);
  const profile = Profile.of(data);
  const pack = "cup" in goal ? goal.cup : null;
  const run = pack && data.runs[pack];
  const round = pack === null ? null : (run?.stages.length ?? 0);
  const track = "cup" in goal ? cupDef(goal.cup).tracks[round!] : goal.track;
  const level = run?.level ?? data.level;
  const seed = randomInt(1, 2 ** 31);
  const setup: RaceSetup = { ...profile.spec, ...(round !== null && { cup: run?.id ?? null }), ...(drift && { drift }) };
  const road = roadPrint((await kitOf(track)).track.def);
  const { rows } = await db.query<{ id: string }>(
    "insert into races (account_id, mode, track, level, sim, round, cup, seed, setup, road) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id",
    [accountId, pack ? "cup" : "race", track, level, SIM_VERSION, round, pack, seed, setup, road],
  );
  const { id } = rows[0];
  return { id, seed, track, level, cup: round === null ? null : (setup.cup ?? id), pack, drift };
}

const SELECT = "select track, level, sim, round, cup, road, seed, setup, extract(epoch from now() - started_at)::float8 as seconds, result from races where id = $1 and account_id = $2";

/**
 * Гонка закончена. Место считает сервер, повторяя её по нажатиям. Второй раз
 * та же гонка ничего не платит, а возвращает прежний ответ.
 */
export async function finishRace(db: Db, judge: Judge, accountId: string, raceId: string, inputs: Uint8Array, retired = false): Promise<RaceReward> {
  const { rows } = await db.query<RaceRow>(SELECT, [raceId, accountId]);
  if (rows.length === 0) throw new Refused("not-found");
  const [race] = rows;
  if (race.result) return { ...race.result, profile: await readProfile(db, accountId) };
  // Гонку проехали на прежней физике: новый сервер повторил бы её иначе.
  if (race.sim !== SIM_VERSION) throw new Refused("old-rules");
  const road = roadPrint((await kitOf(race.track)).track.def);
  if (race.road !== null && race.road !== road) throw new Refused("old-rules");

  const run: RaceRun | null = await judge.run({ kind: "race", track: race.track, level: race.level, seed: race.seed, setup: race.setup, drift: race.setup.drift ?? false, inputs, retired });
  if (!run) throw new Refused("bad-run");
  // Проехать полторы минуты за десять секунд нельзя.
  if (run.ticks * SIM_DT > race.seconds * CLOCK_SLACK + 1) throw new Refused("bad-run");

  return transaction(db, async (q) => {
    const again = await q.query<RaceRow>(`${SELECT} for update`, [raceId, accountId]);
    const { result: known } = again.rows[0];
    if (known) return { ...known, profile: await readProfile(q, accountId) };
    const { profile, result } = await changeProfile(q, accountId, { reason: "race", raceId }, (p) => {
      if (race.round !== null) {
        const pack = race.cup ?? "port";
        // Гонку, брошенную в кубке по прежним правилам, проезжают заново.
        if (retired && !retireCounts(p.data.runs[pack] ?? null)) throw new Refused("refused");
        // Первая гонка серии даёт ей свой номер. Этот этап уже могли закончить по другому билету.
        const stage = { order: run.order, times: run.times, car: race.setup.car };
        if (!p.recordStage(race.round, stage, race.setup.cup ?? raceId, race.level, pack)) throw new Refused("refused");
      }
      return { place: run.place, reward: retired ? 0 : p.finishRace(run.place, race.track, run.best).reward };
    });
    const { rows: names } = await q.query<{ name: string }>("select name from accounts where id = $1", [accountId]);
    await writeParticipants(q, { id: raceId, track: race.track, online: false, rules: `${SIM_VERSION}.${road}` }, lineOf(run, accountId, names[0].name, race.setup, result.reward));
    await q.query("update races set status = 'done', finished_at = now(), result = $2 where id = $1", [raceId, { ...result, finish: run.finish, best: run.best, order: run.order, times: run.times }]);
    return { ...result, profile };
  });
}

/** Участники гонки с ботами для истории. Круги и выстрелы пишем только свои. */
function lineOf(run: RaceRun, account: string, name: string, setup: RaceSetup, reward: number): Participant[] {
  return run.order.map((id, i): Participant => {
    const me = id === PLAYER.id;
    const time = run.times[i];
    const { car, front, rear, levels, modules } = setup;
    return {
      slot: i,
      account: me ? account : null,
      bot: me ? null : id,
      name: me ? name : id,
      car: me ? car : "",
      setup: me ? { car, front, rear, levels, modules } : null,
      place: i + 1,
      time: time === null ? null : toMs(time),
      dnf: time === null,
      substitute: false,
      stats: me ? { shots: run.shots, feats: run.feats } : null,
      reward: me ? reward : 0,
      laps: me ? run.laps : [],
    };
  });
}
