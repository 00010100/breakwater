import pg from "pg";

export type Db = pg.Pool;
/** Пул или соединение внутри транзакции. */
export type Queries = Pick<pg.ClientBase, "query">;

const MIGRATIONS = import.meta.glob<string>("./migrations/*.sql", { query: "?raw", import: "default", eager: true });

export const openDb = (url: string): Db => new pg.Pool({ connectionString: url, max: 10 });

/** Всё внутри выполняется целиком или не выполняется совсем. */
export async function transaction<T>(db: Db, work: (q: Queries) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Копия, снятая раньше этого, перед сменой схемы уже не годится, часы. */
const BACKUP_FRESH_HOURS = 36;

/** Базу с прогрессом игроков нельзя менять без проверенной копии. */
export class NoBackup extends Error {}

/** Есть ли свежая копия этой схемы: запись о ней оставляет deploy/backup.sh после проверки. */
async function backedUp(q: Queries, schema: string): Promise<boolean> {
  const { rows: found } = await q.query<{ log: string | null }>("select to_regclass('backup_log')::text as log");
  if (!found[0].log) return false;
  const { rowCount } = await q.query("select 1 from backup_log where schema = $1 and taken_at > now() - make_interval(hours => $2)", [schema, BACKUP_FRESH_HOURS]);
  return rowCount! > 0;
}

/**
 * Довести базу до текущей схемы. Два сервера одновременно не помешают друг другу.
 * guarded — в базе живой прогресс: без проверенной копии схему не трогаем.
 */
export async function migrate(db: Db, guarded = false): Promise<void> {
  await transaction(db, async (q) => {
    await q.query("select pg_advisory_xact_lock(7007)");
    await q.query("create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())");
    const { rows } = await q.query<{ name: string }>("select name from migrations");
    const done = rows.map((r) => r.name).sort();
    const wanted = Object.entries(MIGRATIONS)
      .map(([path, sql]) => ({ name: path.split("/").pop()!, sql }))
      .filter(({ name }) => !done.includes(name))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (guarded && done.length > 0 && wanted.length > 0 && !(await backedUp(q, done.at(-1)!))) {
      throw new NoBackup(`Схема базы должна измениться (${wanted.map((m) => m.name).join(", ")}), а свежей проверенной копии нет.`);
    }
    for (const { name, sql } of wanted) {
      await q.query(sql);
      await q.query("insert into migrations (name) values ($1)", [name]);
    }
  });
}
