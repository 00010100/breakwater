import { TRACKS } from "../src/game/content/tracks";
import { loadPhysics } from "../src/game/sim/sim";
import { buildApp } from "./app";
import { readConfig } from "./config";
import { migrate, NoBackup, openDb } from "./db";
import { kitOf } from "./jobs";
import { WorkerJudge } from "./judge";

try {
  process.loadEnvFile(".env");
} catch {
  // Файла нет: работают значения по умолчанию.
}

const config = readConfig();
const db = openDb(config.databaseUrl);
// Обрыв свободного соединения с базой не должен ронять сервер.
db.on("error", (error) => console.error("База:", error.message));

try {
  await migrate(db, config.requireBackup);
} catch (error) {
  if (error instanceof NoBackup) {
    console.error(`${error.message} Прежняя версия работает дальше. На сервере от root: bash backup.sh, описание в deploy/README.md.`);
    process.exit(1);
  }
  const { code, message } = error as { code?: string; message: string };
  console.error(`Не могу подключиться к PostgreSQL (${new URL(config.databaseUrl).host}): ${code ?? message}`);
  console.error("Запусти базу: docker compose up -d. Другой адрес задаётся в .env, DATABASE_URL.");
  process.exit(1);
}

// Трассы собираем заранее: иначе первая комната на каждой остановила бы чужие гонки.
await loadPhysics();
await Promise.all(TRACKS.map((t) => kitOf(t.id)));
const judge = new WorkerJudge(new URL("./worker.js", import.meta.url));
const app = buildApp({ db, judge, ...config });
await app.listen({ host: config.host, port: config.port });
console.log(`Сервер Breakwater: http://${config.host}:${config.port}, вход через Telegram ${config.botToken ? "включён" : "выключен"}`);

let closing = false;
async function close(): Promise<void> {
  if (closing) process.exit(1);
  closing = true;
  await app.close();
  await judge.close();
  await db.end();
  process.exit(0);
}
process.on("SIGINT", close);

// При выкладке Dokku сначала ставит новый сервер, потом просит старый закончить.
// Новые игроки уже идут на новый, а начатые гонки доезжают здесь. Второй сигнал
// значит, что ждать больше нельзя.
let leaving = false;
process.on("SIGTERM", async () => {
  if (leaving) return close();
  leaving = true;
  await app.rooms.drain();
  if (!closing) await close();
});
