import { createHmac, timingSafeEqual } from "node:crypto";

/** Сколько секунд после запуска Mini App подпись годится для входа. */
const FRESH_SECONDS = 24 * 3600;
/** Насколько часы Telegram могут спешить относительно наших. */
const SKEW_SECONDS = 300;

export interface TelegramUser {
  /** До 2⁵³, в базе лежит как bigint. */
  id: number;
  name: string;
}

const hmac = (key: string | Buffer, text: string): Buffer => createHmac("sha256", key).update(text).digest();

/** Подпись по правилам Telegram: все поля кроме hash, по алфавиту, по одному в строке. */
export function signInitData(fields: URLSearchParams, botToken: string): string {
  const lines = [...fields]
    .filter(([name]) => name !== "hash")
    .map(([name, value]) => `${name}=${value}`)
    .sort();
  return hmac(hmac("WebAppData", botToken), lines.join("\n")).toString("hex");
}

/** Кто открыл Mini App. null — подпись чужая, просроченная или игрока в ней нет. */
export function checkInitData(initData: string, botToken: string, now = Date.now()): TelegramUser | null {
  if (!botToken) return null;
  const fields = new URLSearchParams(initData);
  // Повтор поля дал бы подписать одно, а прочитать другое.
  if (new Set(fields.keys()).size !== [...fields.keys()].length) return null;
  const hash = fields.get("hash") ?? "";
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  if (!timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(signInitData(fields, botToken), "hex"))) return null;

  const signed = Number(fields.get("auth_date"));
  const age = now / 1000 - signed;
  if (!Number.isInteger(signed) || age > FRESH_SECONDS || age < -SKEW_SECONDS) return null;
  try {
    const user = JSON.parse(fields.get("user") ?? "null") as { id?: unknown; first_name?: unknown; username?: unknown } | null;
    if (!user || !Number.isSafeInteger(user.id) || (user.id as number) <= 0) return null;
    return { id: user.id as number, name: String(user.first_name || user.username || "") };
  } catch {
    return null;
  }
}
