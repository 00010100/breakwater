import type { CarId } from "../src/game/content/cars";
import { carOf } from "../src/game/content/cars";
import type { TrackId } from "../src/game/content/tracks";
import { type CarLevels, tuneCar } from "../src/game/content/upgrades";
import { fromBase64, toBase64 } from "../src/online/inputs";
import type { AttemptReply, Challenge, GhostData, NewChallenge, NewRun } from "../src/online/protocol";
import type { TrialRun } from "../src/online/replay";
import { rulesOf } from "../src/online/rules";
import { randomCode } from "./accounts";
import { type Db, type Queries, transaction } from "./db";
import { Refused } from "./errors";
import { kitOf } from "./jobs";
import type { Judge } from "./judge";

const ID_LENGTH = 8;
const TABLE_LIMIT = 50;

interface ChallengeRow {
  id: string;
  track: TrackId;
  car: CarId;
  levels: CarLevels;
  rules: string;
  by: string;
}

/** Версия условий сейчас: сравнивается с той, при которой бросили вызов. */
const currentRules = async (track: TrackId, car: CarId, levels: CarLevels): Promise<string> =>
  rulesOf((await kitOf(track)).track.def, tuneCar(carOf(car), levels));

/** Записать заезд. У игрока остаётся лучший. Возвращает, стал ли он лучше прежнего. */
async function record(q: Queries, id: string, accountId: string, run: TrialRun, { paint, inputs }: NewRun): Promise<boolean> {
  const { rows } = await q.query<{ time: number }>("select time from attempts where challenge_id = $1 and account_id = $2 for update", [id, accountId]);
  if (rows.length > 0 && rows[0].time <= run.finish) {
    await q.query("update attempts set tries = tries + 1 where challenge_id = $1 and account_id = $2", [id, accountId]);
    return false;
  }
  const { rowCount } = await q.query(
    `insert into attempts (challenge_id, account_id, time, best, splits, ghost, inputs, paint) values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (challenge_id, account_id) do update set
       time = excluded.time, best = excluded.best, splits = excluded.splits, ghost = excluded.ghost,
       inputs = excluded.inputs, paint = excluded.paint, tries = attempts.tries + 1, updated_at = now()
     where excluded.time < attempts.time`,
    [id, accountId, run.finish, run.best, run.splits, Buffer.from(run.ghost), Buffer.from(fromBase64(inputs)), paint],
  );
  return rowCount === 1;
}

/** Бросить вызов: первый заезд автора проверяется так же, как все следующие. */
export async function createChallenge(db: Db, judge: Judge, accountId: string, wanted: NewChallenge): Promise<AttemptReply> {
  const { track, car, levels } = wanted;
  const run = await judge.run({ kind: "trial", track, car, levels, inputs: fromBase64(wanted.inputs) });
  if (!run) throw new Refused("bad-run");
  const rules = await currentRules(track, car, levels);
  const id = randomCode(ID_LENGTH);
  await transaction(db, async (q) => {
    await q.query("insert into challenges (id, account_id, track, car, levels, rules) values ($1, $2, $3, $4, $5, $6)", [id, accountId, track, car, levels, rules]);
    await record(q, id, accountId, run, wanted);
  });
  return { time: run.finish, improved: true, challenge: await readChallenge(db, accountId, id) };
}

async function find(db: Queries, id: string): Promise<ChallengeRow> {
  const { rows } = await db.query<ChallengeRow>(
    `select c.id, c.track, c.car, c.levels, c.rules, a.name as by
     from challenges c join accounts a on a.id = c.account_id where c.id = $1`,
    [id],
  );
  if (rows.length === 0) throw new Refused("not-found");
  return rows[0];
}

/** Условия, таблица и призрак для этого игрока. */
export async function readChallenge(db: Queries, accountId: string, id: string): Promise<Challenge> {
  const challenge = await find(db, id);
  const table = await db.query<{ name: string; time: number; me: boolean }>(
    `select a.name, t.time, t.account_id = $2 as me from attempts t join accounts a on a.id = t.account_id
     where t.challenge_id = $1 order by t.time, t.updated_at limit ${TABLE_LIMIT}`,
    [id, accountId],
  );
  // Едем против лучшего из чужих. Пока чужих нет — против себя.
  const ghosts = await db.query<Omit<GhostData, "points"> & { ghost: Buffer }>(
    `select a.name, t.time, t.paint, t.splits, t.ghost, t.account_id = $2 as me from attempts t join accounts a on a.id = t.account_id
     where t.challenge_id = $1 order by t.account_id = $2, t.time limit 1`,
    [id, accountId],
  );
  const best = ghosts.rows[0];
  const ghost: GhostData | null = best
    ? { name: best.name, time: best.time, paint: best.paint, splits: best.splits, me: best.me, points: toBase64(best.ghost) }
    : null;
  const open = challenge.rules === (await currentRules(challenge.track, challenge.car, challenge.levels));
  return { ...challenge, open, table: table.rows, ghost };
}

/** Заезд по чужим условиям. Время в запросе не передают: его считает сервер. */
export async function attempt(db: Db, judge: Judge, accountId: string, id: string, wanted: NewRun): Promise<AttemptReply> {
  const { track, car, levels, rules } = await find(db, id);
  if (rules !== (await currentRules(track, car, levels))) throw new Refused("old-rules");
  const run = await judge.run({ kind: "trial", track, car, levels, inputs: fromBase64(wanted.inputs) });
  if (!run) throw new Refused("bad-run");
  const improved = await transaction(db, (q) => record(q, id, accountId, run, wanted));
  return { time: run.finish, improved, challenge: await readChallenge(db, accountId, id) };
}

/** Привязка Telegram: заезды двух профилей становятся заездами одного, остаётся лучший. */
export async function mergeAttempts(q: Queries, goes: string, stays: string): Promise<void> {
  await q.query(
    `delete from attempts a using attempts b
     where a.challenge_id = b.challenge_id and a.account_id in ($1, $2) and b.account_id in ($1, $2) and a.account_id <> b.account_id
       and (a.time > b.time or (a.time = b.time and a.account_id = $1))`,
    [goes, stays],
  );
  await q.query("update attempts set account_id = $2 where account_id = $1", [goes, stays]);
  await q.query("update challenges set account_id = $2 where account_id = $1", [goes, stays]);
}
