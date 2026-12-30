import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { CARS } from "../src/game/content/cars";
import { PAINTS } from "../src/game/content/paints";
import { TRACKS } from "../src/game/content/tracks";
import { fromBase64 } from "../src/online/inputs";
import { parseOp } from "../src/online/ops";
import type {
  Account,
  AttemptReply,
  Challenge,
  Health,
  Keep,
  LinkChoice,
  LinkCode,
  Me,
  NewChallenge,
  NewRun,
  RaceReward,
  RaceTape,
  RaceTicket,
  Refusal,
  ServerProfile,
  Session,
} from "../src/online/protocol";
import { SIM_VERSION } from "../src/online/rules";
import { accountOf, confirmLink, lookAtLink, newLinkCode, rename, signInGuest, signInTelegram } from "./accounts";
import { attempt, createChallenge, readChallenge } from "./challenges";
import type { Db } from "./db";
import { Refused } from "./errors";
import type { Judge } from "./judge";
import { Limiter } from "./limiter";
import { act, readProfile } from "./profiles";
import { finishRace, startRace } from "./races";
import type { Rooms } from "./rooms";
import { openSockets } from "./socket";
import { checkInitData } from "./telegram";
import { serveGame } from "./web";

export interface Services {
  db: Db;
  judge: Judge;
  botToken: string;
  /** Папка собранной игры. Нет — сервер отвечает только на /api и /ws. */
  webDir?: string;
  /** Адреса прокси, которым можно верить. Нет — адрес игрока берём из соединения. */
  trustProxy?: string;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Кто спрашивает. Есть у всех запросов, кроме входа и проверки связи. */
    account: Account;
  }
  interface FastifyInstance {
    rooms: Rooms;
  }
}

/** Запись длинного заезда с плавным рулём занимает до 30 КБ. */
const BODY_LIMIT = 128 * 1024;

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
const oneOf = (list: readonly { id: string }[]) => ({ enum: list.map((x) => x.id) });
const uuid = { type: "string", pattern: "^[0-9a-f-]{36}$" };
export const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const INPUTS = { type: "string", minLength: 4, maxLength: 90_000, pattern: "^[A-Za-z0-9+/]+=*$" };

/** Ограничить дорогой запрос: он повторяет целый заезд. */
export type Guard = (request: FastifyRequest) => Promise<void>;

export function buildApp(services: Services): FastifyInstance {
  const { db, judge, botToken, webDir, trustProxy } = services;
  const app = Fastify({ bodyLimit: BODY_LIMIT, trustProxy: trustProxy || false });
  const signIns = new Limiter(60);
  const runs = new Limiter(20);

  app.setErrorHandler((error: Error & { statusCode?: number }, _, reply) => {
    if (error instanceof Refused) return reply.code(error.status).send({ error: error.reason, ...error.extra });
    const status = error.statusCode ?? 500;
    if (status >= 500) console.error(error);
    const reason: Refusal = status >= 500 ? "server" : "bad-request";
    return reply.code(status).send({ error: reason });
  });
  app.setNotFoundHandler((_, reply) => reply.code(404).send({ error: "not-found" satisfies Refusal }));
  // Ответы личные и меняются: ни браузер, ни прокси их не хранит. Файлы игры говорят о себе сами.
  app.addHook("onSend", async (_, reply: FastifyReply) => {
    if (!reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
  });

  app.get("/api/health", async (): Promise<Health> => {
    await db.query("select 1");
    return { telegram: botToken !== "", sim: SIM_VERSION };
  });

  app.decorate("rooms", openSockets(app, db));
  if (webDir) serveGame(app, webDir);

  // ─── Вход ─────────────────────────────────────────────────────────────

  const signIn: Guard = async (request) => {
    if (!signIns.allow(request.ip)) throw new Refused("busy");
  };
  app.post("/api/session/guest", { preHandler: signIn }, async (): Promise<Session> => signInGuest(db));

  app.post<{ Body: { initData: string } }>(
    "/api/session/telegram",
    { preHandler: signIn, schema: { body: object({ initData: text(8192) }) } },
    async ({ body }): Promise<Session> => {
      if (!botToken) throw new Refused("telegram-off");
      const user = checkInitData(body.initData, botToken);
      if (!user) throw new Refused("bad-signature");
      return signInTelegram(db, user);
    },
  );

  // ─── Всё остальное только по ключу ────────────────────────────────────

  app.register(async (own) => {
    own.addHook("onRequest", async (request) => {
      const token = /^Bearer ([\w-]{20,64})$/.exec(request.headers.authorization ?? "")?.[1];
      const account = token ? await accountOf(db, token) : null;
      if (!account) throw new Refused("unauthorized");
      request.account = account;
    });
    const costly: Guard = async ({ account }) => {
      if (!runs.allow(account.id)) throw new Refused("busy");
    };

    own.get("/api/me", async ({ account }): Promise<Me> => ({ account, profile: await readProfile(db, account.id) }));

    own.patch<{ Body: { name: string } }>("/api/me", { schema: { body: object({ name: text(200) }) } }, ({ account, body }): Promise<Account> =>
      rename(db, account.id, body.name),
    );

    own.post<{ Body: { version: number; op: unknown } }>(
      "/api/me/ops",
      { schema: { body: object({ version: { type: "integer", minimum: 1 }, op: { type: "object" } }) } },
      ({ account, body }): Promise<ServerProfile> => {
        const op = parseOp(body.op);
        if (!op) throw new Refused("bad-request");
        return act(db, account.id, body.version, op);
      },
    );

    // Гонки с ботами. track null — следующая гонка кубка. sim — версия физики у игры:
    // страница, открытая до обновления сервера, её не присылает и билета не получит.
    own.post<{ Body: { track: string | null; sim?: number; drift?: boolean } }>(
      "/api/races",
      {
        schema: {
          body: object({ track: { type: ["string", "null"], enum: [...TRACKS.map((t) => t.id), null] }, sim: { type: "integer" }, drift: { type: "boolean" } }, ["track"]),
        },
      },
      ({ account, body }): Promise<RaceTicket> => {
        if (body.sim !== SIM_VERSION) throw new Refused("old-rules");
        return startRace(db, account.id, body.track, body.drift);
      },
    );

    own.post<{ Params: { id: string }; Body: RaceTape }>(
      "/api/races/:id/finish",
      { preHandler: costly, schema: { params: object({ id: uuid }), body: object({ inputs: INPUTS, retired: { type: "boolean" } }, ["inputs"]) } },
      ({ account, params, body }): Promise<RaceReward> => finishRace(db, judge, account.id, params.id, fromBase64(body.inputs), body.retired),
    );

    // Вызовы друзьям.
    const level = { type: "integer", minimum: 1, maximum: 3 };
    const run = { paint: oneOf(PAINTS), inputs: INPUTS };
    const id = object({ id: { type: "string", pattern: "^[A-Z0-9]{8}$" } });
    own.post<{ Body: NewChallenge }>(
      "/api/challenges",
      {
        preHandler: costly,
        schema: { body: object({ ...run, track: oneOf(TRACKS), car: oneOf(CARS), levels: object({ engine: level, tyres: level, hull: level }) }) },
      },
      ({ account, body }): Promise<AttemptReply> => createChallenge(db, judge, account.id, body),
    );
    own.get<{ Params: { id: string } }>("/api/challenges/:id", { schema: { params: id } }, ({ account, params }): Promise<Challenge> =>
      readChallenge(db, account.id, params.id),
    );
    own.post<{ Params: { id: string }; Body: NewRun }>(
      "/api/challenges/:id/attempts",
      { preHandler: costly, schema: { params: id, body: object(run) } },
      ({ account, params, body }): Promise<AttemptReply> => attempt(db, judge, account.id, params.id, body),
    );

    // Привязка Telegram.
    own.post("/api/link", ({ account }): Promise<LinkCode> => newLinkCode(db, account));
    own.post<{ Body: { code: string } }>(
      "/api/link/look",
      { preHandler: costly, schema: { body: object({ code: text(20) }) } },
      ({ account, body }): Promise<LinkChoice> => lookAtLink(db, account, body.code),
    );
    own.post<{ Body: { code: string; keep: Keep } }>(
      "/api/link/confirm",
      { preHandler: costly, schema: { body: object({ code: text(20), keep: { enum: ["browser", "telegram"] } }) } },
      ({ account, body }): Promise<Account> => confirmLink(db, account, body.code, body.keep),
    );
  });

  return app;
}
