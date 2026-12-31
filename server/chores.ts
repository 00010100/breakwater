import type { Db } from "./db";
import { drainOutbox } from "./ratings";
import { abortLost } from "./results";

const EVERY_MS = 60_000;

/** Раз в минуту: доделать отложенное, закрыть гонки упавшего сервера, стереть просроченное. Возвращает, как остановить. */
export function startChores(db: Db): () => void {
  let busy = false;
  const work = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      await drainOutbox(db);
      const lost = await abortLost(db);
      if (lost > 0) console.log(`Прерванных гонок: ${lost}, без мест и штрафов`);
      await db.query("delete from device_codes where expires_at < now()");
      await db.query("delete from operations where created_at < now() - interval '2 days'");
    } catch (error) {
      console.error("Уборка:", (error as Error).message);
    } finally {
      busy = false;
    }
  };
  void work();
  const timer = setInterval(() => void work(), EVERY_MS);
  return () => clearInterval(timer);
}
