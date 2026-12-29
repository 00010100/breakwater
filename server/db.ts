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

/** Довести базу до текущей схемы. Два сервера одновременно не помешают друг другу. */
export async function migrate(db: Db): Promise<void> {
  await transaction(db, async (q) => {
    await q.query("select pg_advisory_xact_lock(7007)");
    await q.query("create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())");
    const { rows } = await q.query<{ name: string }>("select name from migrations");
    const done = new Set(rows.map((r) => r.name));
    for (const [path, sql] of Object.entries(MIGRATIONS).sort(([a], [b]) => a.localeCompare(b))) {
      const name = path.split("/").pop()!;
      if (done.has(name)) continue;
      await q.query(sql);
      await q.query("insert into migrations (name) values ($1)", [name]);
    }
  });
}
