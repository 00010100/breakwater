import { Worker } from "node:worker_threads";
import { Refused } from "./errors";
import { type Job, type JobResult, runJob } from "./jobs";

/** Проверяет заезды, повторяя их по записи. */
export interface Judge {
  run<J extends Job>(job: J): Promise<JobResult<J> | null>;
  close(): Promise<void>;
}

/** В этом же потоке: для тестов. */
export const inlineJudge: Judge = { run: runJob, close: async () => undefined };

/** Больше заездов в очереди не держим: пусть игра повторит позже. */
const QUEUE_LIMIT = 32;

/** В отдельном потоке, по одному заезду за раз. */
export class WorkerJudge implements Judge {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, { done: (r: never) => void; fail: (e: Error) => void }>();
  private nextId = 1;
  private readonly file: URL;

  constructor(file: URL) {
    this.file = file;
  }

  private start(): Worker {
    const worker = new Worker(this.file);
    worker.unref();
    worker.on("message", ({ id, result, error }: { id: number; result: never; error?: string }) => {
      const task = this.waiting.get(id);
      this.waiting.delete(id);
      if (error === undefined) task?.done(result);
      else task?.fail(new Error(error));
    });
    // Поток упал: ждущим честный отказ, следующий заезд запустит новый.
    worker.on("error", (error) => {
      if (this.worker === worker) this.worker = null;
      for (const task of this.waiting.values()) task.fail(error as Error);
      this.waiting.clear();
    });
    return worker;
  }

  run<J extends Job>(job: J): Promise<JobResult<J> | null> {
    if (this.waiting.size >= QUEUE_LIMIT) return Promise.reject(new Refused("busy"));
    this.worker ??= this.start();
    const id = this.nextId++;
    return new Promise((done, fail) => {
      this.waiting.set(id, { done, fail });
      this.worker!.postMessage({ id, job });
    });
  }

  async close(): Promise<void> {
    await this.worker?.terminate();
    this.worker = null;
  }
}
