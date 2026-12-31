import pg from "pg";
import { describe } from "vitest";
import { type Db, migrate, openDb } from "../db";

// Проверки сервера идут на настоящем PostgreSQL, в отдельной базе breakwater_test.
// Каждому файлу своя схема: файлы идут параллельно и друг другу не мешают.

const SERVER = process.env.TEST_DATABASE_URL ?? "postgres://breakwater:breakwater@localhost:5434/breakwater";

const alive = await (async () => {
  const client = new pg.Client({ connectionString: SERVER, connectionTimeoutMillis: 1500 });
  try {
    await client.connect();
    const { rowCount } = await client.query("select 1 from pg_database where datname = 'breakwater_test'");
    // Соседний файл мог создать базу в тот же миг.
    if (rowCount === 0) await client.query("create database breakwater_test").catch(() => undefined);
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
})();

/** Без базы проверки сервера пропускаются: игре она не нужна. */
export const withDb = alive ? describe : describe.skip;
if (!alive) console.warn("PostgreSQL не отвечает, проверки сервера пропущены. Запусти базу: npm run db");

/** Пустая база под один файл проверок, без единой таблицы. */
export async function emptyDb(schema: string): Promise<Db> {
  const url = new URL(SERVER);
  url.pathname = "/breakwater_test";
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  await admin.query(`drop schema if exists ${schema} cascade`);
  await admin.query(`create schema ${schema}`);
  await admin.end();
  url.searchParams.set("options", `-c search_path=${schema}`);
  return openDb(url.href);
}

/** Пустая база с нынешней схемой. */
export async function freshDb(schema: string): Promise<Db> {
  const db = await emptyDb(schema);
  await migrate(db);
  return db;
}
