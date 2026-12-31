import type { FastifyInstance, FastifyRequest } from "fastify";
import * as oidc from "openid-client";
import { completeLogin, loginAttempt, rememberLogin, signInTicket } from "./accounts";
import type { Db } from "./db";
import { Refused } from "./errors";
import type { Limiter } from "./limiter";
import type { Session } from "../src/online/protocol";

/** Кто подтверждает личность. В тестах вместо него стоит свой сервер. */
const ISSUER = "https://oauth.telegram.org";
const COOKIE = "bw_login";
const HOME = "/";

/**
 * Ключ из BotFather как есть. Библиотека по стандарту закодировала бы в нём дефисы
 * и подчёркивания, и сервер, который их не раскодирует, ключ не узнал бы. Без
 * кодирования такой ключ одинаково читают и те, и другие.
 */
const basic =
  (id: string, secret: string): oidc.ClientAuth =>
  (_server, _client, _body, headers) =>
    headers.set("authorization", `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`);

export interface LoginConfig {
  id: string;
  secret: string;
  publicUrl: string;
  issuer?: string;
}

/**
 * «Увійти через Telegram» в обычном браузере: OpenID Connect, код с PKCE. Проверяет
 * ответ готовая библиотека, ключ профиля в адресе страницы не появляется.
 */
export function serveLogin(app: FastifyInstance, db: Db, config: LoginConfig, tries: Limiter): void {
  const { id, secret, publicUrl, issuer = ISSUER } = config;
  let ready: Promise<oidc.Configuration> | null = null;
  const discover = (): Promise<oidc.Configuration> =>
    (ready ??= oidc
      .discovery(new URL(issuer), id, undefined, basic(id, secret), issuer.startsWith("http:") ? { execute: [oidc.allowInsecureRequests] } : undefined)
      .catch((error) => {
        // Telegram сейчас не ответил: спросим в следующий раз.
        ready = null;
        throw error;
      }));

  const origin = (request: FastifyRequest): string => publicUrl.replace(/\/$/, "") || `${request.protocol}://${request.host}`;
  const callback = (request: FastifyRequest): string => `${origin(request)}/api/auth/telegram/callback`;
  const cookie = (request: FastifyRequest, value: string, seconds: number): string =>
    `${COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${seconds}${origin(request).startsWith("https:") ? "; Secure" : ""}`;
  const stateOf = (request: FastifyRequest): string => /(?:^|;\s*)bw_login=([\w-]{20,100})/.exec(request.headers.cookie ?? "")?.[1] ?? "";

  app.get("/api/auth/telegram", async (request, reply) => {
    if (!tries.allow(request.ip)) throw new Refused("busy");
    const provider = await discover();
    const verifier = oidc.randomPKCECodeVerifier();
    const [state, nonce] = [oidc.randomState(), oidc.randomNonce()];
    await rememberLogin(db, { state, verifier, nonce });
    const to = oidc.buildAuthorizationUrl(provider, {
      redirect_uri: callback(request),
      scope: "openid profile",
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
      nonce,
    });
    return reply.header("set-cookie", cookie(request, state, 600)).redirect(to.href);
  });

  // Игрок отказался, вернулся слишком поздно или ответ не сошёлся: в игру, без входа.
  app.get("/api/auth/telegram/callback", async (request, reply) => {
    const state = stateOf(request);
    const attempt = state ? await loginAttempt(db, state) : null;
    if (!attempt) return reply.redirect(`${HOME}?login=failed`);
    try {
      const { search } = new URL(request.url, "http://local");
      const tokens = await oidc.authorizationCodeGrant(await discover(), new URL(callback(request) + search), {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims()!;
      // Номер игрока в Telegram: тот же, что подписан в Mini App. По имени профили не соединяем.
      const user = Number(claims.id);
      if (!Number.isSafeInteger(user) || user <= 0) throw new Error("В ответе Telegram нет номера игрока");
      const ticket = await completeLogin(db, state, { id: user, name: String(claims.name ?? claims.preferred_username ?? "") }, claims.sub);
      return await reply.redirect(`${HOME}?login=${ticket}`);
    } catch (error) {
      // Ни кода, ни ответа Telegram в журнал не пишем.
      console.error("Вход через Telegram:", (error as { code?: string }).code ?? (error as Error).name);
      return reply.redirect(`${HOME}?login=failed`);
    }
  });

  app.post<{ Body: { ticket: string } }>(
    "/api/session/ticket",
    { schema: { body: { type: "object", properties: { ticket: { type: "string", pattern: "^[\\w-]{20,64}$" } }, required: ["ticket"], additionalProperties: false } } },
    async (request, reply): Promise<Session> => {
      const session = await signInTicket(db, stateOf(request), request.body.ticket);
      reply.header("set-cookie", cookie(request, "", 0));
      return session;
    },
  );
}
