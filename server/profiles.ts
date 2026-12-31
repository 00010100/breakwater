import { Profile } from "../src/app/profile";
import { applyOp, type Op } from "../src/online/ops";
import type { ServerProfile } from "../src/online/protocol";
import { type Db, type Queries, transaction } from "./db";
import { Refused } from "./errors";

interface Row {
  version: number;
  data: unknown;
}

export async function readProfile(db: Queries, accountId: string): Promise<ServerProfile> {
  const { rows } = await db.query<Row>("select version, data from profiles where account_id = $1", [accountId]);
  return { version: rows[0].version, data: Profile.of(rows[0].data).data };
}

/** Откуда взялись или куда ушли деньги. */
interface Entry {
  reason: string;
  raceId?: string;
}

/** Портовая серия лежит и на прежнем месте: сервер 0.4 после отката найдёт её там же. */
const written = ({ data }: Profile): object => ({ ...data, cup: data.runs.port ?? null });

/**
 * Единственное место, где профиль меняется. Строка на это время закрыта для
 * других запросов, версия растёт на единицу, движение денег уходит в ledger.
 */
export async function changeProfile<T>(
  q: Queries,
  accountId: string,
  entry: Entry,
  change: (profile: Profile, version: number) => T,
): Promise<{ profile: ServerProfile; result: T }> {
  const { rows } = await q.query<Row>("select version, data from profiles where account_id = $1 for update", [accountId]);
  const profile = Profile.of(rows[0].data);
  const before = profile.data.credits;
  const result = change(profile, rows[0].version);
  const version = rows[0].version + 1;
  await q.query("update profiles set version = $2, data = $3, updated_at = now() where account_id = $1", [accountId, version, written(profile)]);
  const amount = profile.data.credits - before;
  if (amount !== 0) {
    await q.query(
      "insert into ledger (account_id, version, reason, amount, balance, race_id) values ($1, $2, $3, $4, $5, $6)",
      [accountId, version, entry.reason, amount, profile.data.credits, entry.raceId ?? null],
    );
  }
  return { profile: { version, data: profile.data }, result };
}

/**
 * Действие игрока. version — какой профиль он видел: если с тех пор профиль
 * изменился, действие не выполняется, а игра получает свежий. id — номер самого
 * действия: повтор с тем же номером второй раз ничего не покупает.
 */
export const act = (db: Db, accountId: string, version: number, op: Op, id?: string): Promise<ServerProfile> =>
  transaction(db, async (q) => {
    // Ответ на это действие потерялся, и игра прислала его ещё раз: оно уже выполнено.
    if (id !== undefined) {
      const { rowCount } = await q.query("insert into operations (account_id, id) values ($1, $2) on conflict do nothing", [accountId, id]);
      if (!rowCount) return readProfile(q, accountId);
    }
    const { profile } = await changeProfile(q, accountId, { reason: op.type }, (p, now) => {
      if (now !== version) throw new Refused("conflict", { profile: { version: now, data: p.data } });
      if (!applyOp(p, op)) throw new Refused("refused", { profile: { version: now, data: p.data } });
    });
    return profile;
  });
