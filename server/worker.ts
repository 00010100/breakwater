import { parentPort } from "node:worker_threads";
import { type Job, runJob } from "./jobs";

// Повтор гонки занимает около половины секунды. В своём потоке он не тормозит
// живые заезды, которые сервер считает 60 раз в секунду.
parentPort!.on("message", async ({ id, job }: { id: number; job: Job }) => {
  try {
    parentPort!.postMessage({ id, result: await runJob(job) });
  } catch (error) {
    parentPort!.postMessage({ id, error: String(error) });
  }
});
