import type { FastifyInstance } from "fastify";
import { vi } from "vitest";
import { AccountDesk, type TelegramLaunch } from "../../src/app/online/account";
import { Api, type ApiError } from "../../src/app/online/api";
import { ServerSync } from "../../src/app/online/sync";
import { memoryStore } from "../../src/app/store";

const outside = globalThis.fetch;

/** Сеть между клиентом игры и сервером в одном процессе. down — связи нет. */
export class Wire {
  down = false;
  /** Сервер ответил, но ответ до игры не дошёл. */
  loseReplies = 0;
  readonly app: FastifyInstance;

  constructor(app: FastifyInstance) {
    this.app = app;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      // Сам сервер ходит за входом по настоящим адресам.
      if (!url.startsWith("/")) return outside(url, init);
      if (this.down) throw new TypeError("network");
      const reply = await app.inject({ method: init.method as "GET", url, headers: init.headers as Record<string, string>, payload: init.body as string | undefined });
      if (this.loseReplies > 0) {
        this.loseReplies -= 1;
        throw new TypeError("network");
      }
      return new Response(reply.body, { status: reply.statusCode });
    });
  }
}

/** Игра на одном устройстве: тот же код, что в браузере. */
export async function device(launch: TelegramLaunch | null = null, store = memoryStore()) {
  const api = new Api();
  const desk = new AccountDesk(api, store, launch);
  const errors: (string | null)[] = [];
  const sync = new ServerSync(api, store, await desk.enter(), (e: ApiError | null) => errors.push(e?.reason ?? null));
  return { api, desk, store, sync, errors };
}
export type Device = Awaited<ReturnType<typeof device>>;
