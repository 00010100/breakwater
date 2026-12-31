import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { CARS } from "../src/game/content/cars";
import { type CupId, CUPS, cupWith } from "../src/game/content/cups";
import { PAINTS } from "../src/game/content/paints";
import { LEVELS } from "../src/game/content/rivals";
import { type TrackId, TRACKS } from "../src/game/content/tracks";
import { fromBase64 } from "../src/online/inputs";
import { parseOp } from "../src/online/ops";
import type { Features } from "../src/online/features";
import { RACE_MODES } from "../src/online/protocol";
import type {
  Account,
  ArchiveLine,
  AttemptReply,
  Challenge,
  Health,
  Keep,
  Leaderboard,
  LinkChoice,
  LinkCode,
  Me,
  NewChallenge,
  NewRun,
  RaceDetails,
  RaceFilter,
  RacePage,
  RaceReward,
  RaceTape,
  RaceTicket,
  Refusal,
  SeriesLine,
  ServerProfile,
  Session,
} from "../src/online/protocol";
import { SIM_VERSION } from "../src/online/rules";
import { accountOf, confirmLink, lookAtLink, type Member, newDeviceCode, newLinkCode, rename, signInCode, signInGuest, signInTelegram, signOut } from "./accounts";
import { attempt, createChallenge, readChallenge } from "./challenges";
import type { Db } from "./db";
import { Refused } from "./errors";
import { featuresFor, readSwitches, type Switches } from "./features";
import { archive, lapBoard, ratingBoard, readArchives, readRace, readRaces, readSeries } from "./history";
import type { Judge } from "./judge";
import { Limiter } from "./limiter";
import { type LoginConfig, serveLogin } from "./login";
import { act, readProfile } from "./profiles";
import { finishRace, startRace } from "./races";
import { ratingOf } from "./ratings";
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
  /** Вход через Telegram в обычном браузере. Пустой номер — его нет. */
  login?: LoginConfig;
  /** Адрес игры снаружи: с других страниц живую гонку не открыть. */
  publicUrl?: string;
  /** Какие возможности кому видны. */
  switches?: Switches;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Кто спрашивает. Есть у всех запросов, кроме входа и проверки связи. */
    account: Member;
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
  const { db, judge, botToken, webDir, trustProxy, login, publicUrl = "", switches = readSwitches("") } = services;
  const app = Fastify({ bodyLimit: BODY_LIMIT, trustProxy: trustProxy || false });
  const signIns = new Limiter(60);
  const runs = new Limiter(20);
  /** Код второго устройства подбирать бессмысленно: мало попыток. */
  const codes = new Limiter(10);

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
    return { telegram: botToken !== "", login: Boolean(login?.id && login.secret), profile: switches.profile !== "off", sim: SIM_VERSION };
  });

  app.decorate("rooms", openSockets(app, db, { switches, publicUrl }));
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

  app.post<{ Body: { code: string } }>("/api/session/code", { schema: { body: object({ code: text(20) }) } }, async ({ ip, body }): Promise<Session> => {
    if (!codes.allow(ip)) throw new Refused("busy");
    return signInCode(db, body.code);
  });
  if (login?.id && login.secret) serveLogin(app, db, login, signIns);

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

    const seen = (account: Member): Features => featuresFor(switches, account.tester);

    own.get("/api/me", async ({ account: { tester, ...account } }): Promise<Me> => ({
      account,
      profile: await readProfile(db, account.id),
      features: featuresFor(switches, tester),
      series: await readSeries(db, account.id, true),
      rating: await ratingOf(db, account.id),
    }));

    own.delete("/api/session", async (request): Promise<object> => {
      await signOut(db, request.headers.authorization!.slice(7));
      return {};
    });
    own.post("/api/devices", ({ account }): Promise<LinkCode> => newDeviceCode(db, account));

    own.patch<{ Body: { name: string } }>("/api/me", { schema: { body: object({ name: text(200) }) } }, ({ account, body }): Promise<Account> =>
      rename(db, account.id, body.name),
    );

    own.post<{ Body: { version: number; op: unknown; id?: string } }>(
      "/api/me/ops",
      { schema: { body: object({ version: { type: "integer", minimum: 1 }, op: { type: "object" }, id: { type: "string", pattern: "^[\\w-]{8,40}$" } }, ["version", "op"]) } },
      ({ account, body }): Promise<ServerProfile> => {
        const op = parseOp(body.op);
        if (!op) throw new Refused("bad-request");
        return act(db, account.id, body.version, op, body.id);
      },
    );

    // Гонки с ботами: на трассе или следующая в кубке cup. sim — версия физики у игры:
    // страница, открытая до обновления сервера, прежнюю и пришлёт, и билета не получит.
    own.post<{ Body: { track?: TrackId | null; cup?: CupId; sim?: number; drift?: boolean } }>(
      "/api/races",
      {
        schema: {
          body: object({ track: { type: ["string", "null"], enum: [...TRACKS.map((t) => t.id), null] }, cup: oneOf(CUPS), sim: { type: "integer" }, drift: { type: "boolean" } }, []),
        },
      },
      ({ account, body }): Promise<RaceTicket> => {
        if (body.sim !== SIM_VERSION) throw new Refused("old-rules");
        const cup = body.cup ?? (body.track ? cupWith(body.track).id : null);
        if (cup === "horizon" && !seen(account)[body.cup ? "horizon" : "height"]) throw new Refused("off");
        if (body.cup) return startRace(db, account.id, { cup: body.cup }, body.drift);
        if (!body.track) throw new Refused("bad-request");
        return startRace(db, account.id, { track: body.track }, body.drift);
      },
    );

    own.post<{ Params: { id: string }; Body: RaceTape }>(
      "/api/races/:id/finish",
      { preHandler: costly, schema: { params: object({ id: uuid }), body: object({ inputs: INPUTS, retired: { type: "boolean" } }, ["inputs"]) } },
      ({ account, params, body }): Promise<RaceReward> => finishRace(db, judge, account.id, params.id, fromBase64(body.inputs), body.retired),
    );

    // История и таблицы.
    own.get<{ Querystring: RaceFilter & { before?: string } }>(
      "/api/me/races",
      {
        schema: {
          querystring: object(
            { mode: { enum: RACE_MODES }, track: oneOf(TRACKS), car: oneOf(CARS), level: oneOf(LEVELS), cup: oneOf(CUPS), before: { type: "string", pattern: "^\\d{1,16}_[0-9a-f-]{36}$" } },
            [],
          ),
        },
      },
      ({ account, query: { before, ...filter } }): Promise<RacePage> => readRaces(db, account.id, filter, before),
    );
    own.get<{ Params: { id: string } }>("/api/races/:id", { schema: { params: object({ id: uuid }) } }, ({ account, params }): Promise<RaceDetails> =>
      readRace(db, account.id, params.id),
    );
    own.get("/api/me/series", ({ account }): Promise<SeriesLine[]> => readSeries(db, account.id));
    own.get<{ Querystring: { track?: TrackId } }>(
      "/api/leaderboards",
      { schema: { querystring: object({ track: oneOf(TRACKS) }, []) } },
      ({ account, query }): Promise<Leaderboard> => (query.track ? lapBoard(db, account.id, query.track) : ratingBoard(db, account.id)),
    );

    // Прогресс из браузера, сохранённый на память.
    own.get("/api/me/archives", ({ account }): Promise<ArchiveLine[]> => readArchives(db, account.id));
    own.post<{ Body: { data: object } }>("/api/me/archives", { preHandler: costly, schema: { body: object({ data: { type: "object" } }) } }, ({ account, body }): Promise<ArchiveLine[]> =>
      archive(db, account.id, body.data),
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
