import { afterAll, beforeEach, expect, it } from "vitest";
import { type Db, migrate, NoBackup } from "../db";
import { freshDb, withDb } from "./base";

withDb("схема базы не меняется без проверенной копии", () => {
  let db: Db;
  /** Последняя миграция, какой она записана в базе. */
  let last = "";
  beforeEach(async () => {
    await db?.end();
    db = await freshDb("backup_gate");
    const { rows } = await db.query<{ name: string }>("select name from migrations order by name desc limit 2");
    last = rows[1].name;
    // База предыдущей версии: одна миграция ещё впереди. Сами таблицы уже есть, поэтому вторая попытка их создать упадёт.
    await db.query("delete from migrations where name = $1", [rows[0].name]);
  });
  afterAll(async () => void (await db.end()));

  const log = (schema: string, hours: number) =>
    db.query("create table if not exists backup_log (taken_at timestamptz primary key default now(), schema text not null, file text not null)").then(() =>
      db.query("insert into backup_log (taken_at, schema, file) values (now() - make_interval(hours => $2), $1, 'x.dump')", [schema, hours]),
    );

  it("копии нет, она старая или снята с другой схемы — отказ, и ничего не тронуто", async () => {
    await expect(migrate(db, true)).rejects.toBeInstanceOf(NoBackup);
    await log(last, 40);
    await expect(migrate(db, true)).rejects.toBeInstanceOf(NoBackup);
    await log("000_other.sql", 1);
    await expect(migrate(db, true)).rejects.toBeInstanceOf(NoBackup);
  });

  it("со свежей копией запрет снят", async () => {
    await log(last, 1);
    // Дошли до самой миграции: её таблицы уже на месте, поэтому ругается уже PostgreSQL.
    await expect(migrate(db, true)).rejects.not.toBeInstanceOf(NoBackup);
  });

  it("на своём компьютере и в базе без изменений копия не нужна", async () => {
    await expect(migrate(db)).rejects.not.toBeInstanceOf(NoBackup);

  });
});
