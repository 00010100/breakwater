import { createHash, randomBytes, randomInt } from "node:crypto";
import { Profile } from "../src/app/profile";
import { type Account, type Keep, type LinkChoice, type LinkCode, NAME_LIMIT, type ProfileGist, type Session } from "../src/online/protocol";
import { mergeAttempts } from "./challenges";
import { type Db, type Queries, transaction } from "./db";
import { Refused } from "./errors";
import { gistOf, mergeHistory } from "./history";
import type { TelegramUser } from "./telegram";

interface AccountRow {
  id: string;
  name: string;
  telegram_id: string | null;
  tester: boolean;
}

/** Профиль глазами сервера. */
export interface Member extends Account {
  /** Видит возможности, которые ещё проверяются. */
  tester: boolean;
}

const COLUMNS = "id, name, telegram_id, tester";
const toMember = ({ id, name, telegram_id, tester }: AccountRow): Member => ({ id, name, telegram: telegram_id !== null, tester });
const toAccount = ({ id, name, telegram_id }: AccountRow): Account => ({ id, name, telegram: telegram_id !== null });
const hashOf = (token: string): Buffer => createHash("sha256").update(token).digest();

/** Имя, которое увидят другие: без управляющих знаков и лишних пробелов. */
export function cleanName(raw: string): string {
  const text = raw.normalize("NFC").replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/g, " ").trim();
  return [...text].slice(0, NAME_LIMIT).join("").trim();
}

const guestName = (): string => `Гонщик ${randomInt(100, 1000)}`;

async function openSession(q: Queries, accountId: string): Promise<string> {
  const token = randomBytes(24).toString("base64url");
  await q.query("insert into sessions (token_hash, account_id) values ($1, $2)", [hashOf(token), accountId]);
  return token;
}

async function create(q: Queries, name: string, telegramId: number | null): Promise<AccountRow> {
  const { rows } = await q.query<AccountRow>(
    `insert into accounts (name, telegram_id) values ($1, $2)
     on conflict (telegram_id) do update set telegram_id = excluded.telegram_id
     returning ${COLUMNS}`,
    [name, telegramId],
  );
  if (telegramId !== null) await identify(q, "telegram", String(telegramId), rows[0].id);
  // Новый профиль всегда пустой: прогресс из браузера сервер не принимает.
  await q.query("insert into profiles (account_id, data) values ($1, $2) on conflict do nothing", [rows[0].id, Profile.of({}).data]);
  return rows[0];
}

/** Провайдер подтвердил, что это тот же человек. */
const identify = (q: Queries, provider: string, subject: string, accountId: string) =>
  q.query(
    `insert into identities (provider, subject, account_id) values ($1, $2, $3)
     on conflict (provider, subject) do update set account_id = excluded.account_id, verified_at = now()`,
    [provider, subject, accountId],
  );

/** Гость: профиль без имени и пароля, ключ от него лежит в браузере. */
export const signInGuest = (db: Db): Promise<Session> =>
  transaction(db, async (q) => {
    const row = await create(q, guestName(), null);
    return { token: await openSession(q, row.id), account: toAccount(row) };
  });

export const signInTelegram = (db: Db, user: TelegramUser): Promise<Session> =>
  transaction(db, async (q) => {
    const row = await create(q, cleanName(user.name) || guestName(), user.id);
    return { token: await openSession(q, row.id), account: toAccount(row) };
  });

/** Игрок вышел на этом устройстве. Профиль и остальные устройства не меняются. */
export const signOut = (db: Queries, token: string) => db.query("delete from sessions where token_hash = $1", [hashOf(token)]);

export async function accountOf(db: Queries, token: string): Promise<Member | null> {
  const { rows } = await db.query<AccountRow>(
    "select a.id, a.name, a.telegram_id, a.tester from sessions s join accounts a on a.id = s.account_id where s.token_hash = $1",
    [hashOf(token)],
  );
  return rows.length > 0 ? toMember(rows[0]) : null;
}

export async function rename(db: Queries, id: string, raw: string): Promise<Account> {
  const name = cleanName(raw);
  if (!name) throw new Refused("bad-request");
  const { rows } = await db.query<AccountRow>("update accounts set name = $2 where id = $1 returning id, name, telegram_id, tester", [id, name]);
  return toAccount(rows[0]);
}

// ─── Привязка Telegram ──────────────────────────────────────────────────

const CODE_SECONDS = 600;
/** Без похожих друг на друга знаков: код набирают руками. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const randomCode = (length: number): string =>
  Array.from({ length }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");

/** Код показывает браузер, вводят его в игре внутри Telegram. */
export async function newLinkCode(db: Db, account: Account): Promise<LinkCode> {
  if (account.telegram) throw new Refused("refused");
  const code = randomCode(8);
  await db.query(
    `insert into link_codes (code, account_id, expires_at) values ($1, $2, now() + make_interval(secs => $3))
     on conflict (account_id) do update set code = excluded.code, expires_at = excluded.expires_at`,
    [code, account.id, CODE_SECONDS],
  );
  return { code, seconds: CODE_SECONDS };
}

const normal = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

async function codeOwner(q: Queries, raw: string): Promise<string> {
  const { rows } = await q.query<{ account_id: string }>(
    `select c.account_id from link_codes c join accounts a on a.id = c.account_id
     where c.code = $1 and c.expires_at > now() and a.telegram_id is null and a.merged_into is null for update of c`,
    [normal(raw)],
  );
  if (rows.length === 0) throw new Refused("not-found");
  return rows[0].account_id;
}

async function gist(q: Queries, id: string): Promise<ProfileGist> {
  const { rows } = await q.query<{ name: string; data: unknown }>(
    "select a.name, p.data from accounts a join profiles p on p.account_id = a.id where a.id = $1",
    [id],
  );
  const { data } = Profile.of(rows[0].data);
  return gistOf(rows[0].name, data);
}

/** Что лежит в обоих профилях: игрок сам выбирает, какой останется. */
export const lookAtLink = (db: Db, telegram: Account, code: string): Promise<LinkChoice> =>
  transaction(db, async (q) => {
    if (!telegram.telegram) throw new Refused("refused");
    return { browser: await gist(q, await codeOwner(q, code)), telegram: await gist(q, telegram.id) };
  });

/** Соединить: дальше и браузер, и Telegram открывают один профиль. Прогресс не складывается. */
export const confirmLink = (db: Db, telegram: Account, code: string, keep: Keep): Promise<Account> =>
  transaction(db, async (q) => {
    if (!telegram.telegram) throw new Refused("refused");
    const browser = await codeOwner(q, code);
    const [stays, goes] = keep === "browser" ? [browser, telegram.id] : [telegram.id, browser];
    const { rows } = await q.query<{ telegram_id: string }>("select telegram_id from accounts where id = $1 for update", [telegram.id]);
    await q.query("update accounts set telegram_id = null, merged_into = $2 where id = $1", [goes, stays]);
    await q.query("update accounts set telegram_id = $2 where id = $1", [stays, rows[0].telegram_id]);
    await q.query("update sessions set account_id = $2 where account_id = $1", [goes, stays]);
    await q.query("update identities set account_id = $2 where account_id = $1", [goes, stays]);
    await mergeAttempts(q, goes, stays);
    await mergeHistory(q, goes, stays);
    await q.query("delete from link_codes where account_id = $1", [browser]);
    const done = await q.query<AccountRow>(`select ${COLUMNS} from accounts where id = $1`, [stays]);
    return toAccount(done.rows[0]);
  });

// ─── Второе устройство ──────────────────────────────────────────────────

const DEVICE_SECONDS = 300;

/** Код для входа на другом устройстве: телефон и компьютер откроют один профиль. */
export async function newDeviceCode(db: Db, account: Account): Promise<LinkCode> {
  const code = randomCode(8);
  await db.query(
    `insert into device_codes (code, account_id, expires_at) values ($1, $2, now() + make_interval(secs => $3))
     on conflict (account_id) do update set code = excluded.code, expires_at = excluded.expires_at`,
    [code, account.id, DEVICE_SECONDS],
  );
  return { code, seconds: DEVICE_SECONDS };
}

/** Войти по коду. Код срабатывает один раз. */
export const signInCode = (db: Db, raw: string): Promise<Session> =>
  transaction(db, async (q) => {
    const { rows } = await q.query<{ account_id: string }>("delete from device_codes where code = $1 and expires_at > now() returning account_id", [normal(raw)]);
    if (rows.length === 0) throw new Refused("not-found");
    const { account_id: id } = rows[0];
    const found = await q.query<AccountRow>(`select ${COLUMNS} from accounts where id = $1`, [id]);
    return { token: await openSession(q, id), account: toAccount(found.rows[0]) };
  });

// ─── Вход через Telegram в браузере ─────────────────────────────────────

const LOGIN_SECONDS = 600;

export interface LoginAttempt {
  state: string;
  verifier: string;
  nonce: string;
}

export async function rememberLogin(db: Queries, { state, verifier, nonce }: LoginAttempt): Promise<void> {
  await db.query("delete from login_attempts where expires_at < now()");
  await db.query("insert into login_attempts (state, verifier, nonce, expires_at) values ($1, $2, $3, now() + make_interval(secs => $4))", [state, verifier, nonce, LOGIN_SECONDS]);
}

/** Начатый вход. Ответ Telegram принимаем один раз. */
export async function loginAttempt(db: Queries, state: string): Promise<LoginAttempt | null> {
  const { rows } = await db.query<LoginAttempt>("select state, verifier, nonce from login_attempts where state = $1 and account_id is null and expires_at > now()", [state]);
  return rows[0] ?? null;
}

/** Telegram подтвердил игрока: тот же номер, что и в Mini App, открывает тот же профиль. */
export const completeLogin = (db: Db, state: string, user: TelegramUser, subject: string): Promise<string> =>
  transaction(db, async (q) => {
    const row = await create(q, cleanName(user.name) || guestName(), user.id);
    await identify(q, "telegram-login", subject, row.id);
    const ticket = randomBytes(24).toString("base64url");
    await q.query("update login_attempts set account_id = $2, ticket = $3, expires_at = now() + interval '2 minutes' where state = $1", [state, row.id, ticket]);
    return ticket;
  });

/** Обменять билет на ключ. state приходит из закрытого cookie: чужой билет без него не сработает. */
export const signInTicket = (db: Db, state: string, ticket: string): Promise<Session> =>
  transaction(db, async (q) => {
    const { rows } = await q.query<{ account_id: string }>("delete from login_attempts where state = $1 and ticket = $2 and expires_at > now() returning account_id", [state, ticket]);
    if (rows.length === 0) throw new Refused("not-found");
    const found = await q.query<AccountRow>(`select ${COLUMNS} from accounts where id = $1`, [rows[0].account_id]);
    return { token: await openSession(q, found.rows[0].id), account: toAccount(found.rows[0]) };
  });
