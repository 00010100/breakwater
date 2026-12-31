import type { Refusal } from "../../online/protocol";

/** Сколько ждать ответа. Проверка заезда на сервере занимает до пары секунд. */
const TIMEOUT_MS = 12_000;

/** Сервер отказал или не ответил. */
export class ApiError extends Error {
  /** offline — ответа не было, запрос можно повторить. */
  readonly reason: Refusal | "offline";
  readonly body: Record<string, unknown>;

  constructor(reason: Refusal | "offline", body: Record<string, unknown> = {}) {
    super(reason);
    this.reason = reason;
    this.body = body;
  }
}

/** Запросы к серверу. Без него игра работает дальше, поэтому каждый вызов готов к отказу. */
export class Api {
  /** Ключ профиля. null — ещё не вошли. */
  token: string | null = null;

  get = <T>(path: string): Promise<T> => this.call<T>("GET", path);
  post = <T>(path: string, body: object = {}): Promise<T> => this.call<T>("POST", path, body);
  remove = <T>(path: string): Promise<T> => this.call<T>("DELETE", path);
  patch = <T>(path: string, body: object): Promise<T> => this.call<T>("PATCH", path, body);

  private async call<T>(method: string, path: string, body?: object): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body) headers["content-type"] = "application/json";
    let status: number;
    let answer: unknown;
    try {
      const response = await fetch(`/api/${path}`, {
        method,
        headers,
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      // Прокси без сервера отвечает не JSON: для игры это то же, что нет связи.
      answer = await response.json();
    } catch {
      throw new ApiError("offline");
    }
    if (status < 400) return answer as T;
    const refusal = (answer ?? {}) as Record<string, unknown>;
    throw new ApiError((refusal.error as Refusal | undefined) ?? "offline", refusal);
  }
}

/** Что сказать игроку. */
export const REFUSAL_TEXT: Record<Refusal | "offline", string> = {
  offline: "Сервер не відповідає",
  unauthorized: "Сервер не впізнав профіль",
  "bad-request": "Сервер не зрозумів запит",
  "not-found": "Не знайдено",
  conflict: "Профіль змінився в іншому вікні",
  refused: "Сервер відмовив",
  "bad-run": "Сервер не зарахував цей заїзд",
  "bad-signature": "Telegram не підтвердив вхід. Відкрий гру з бота ще раз",
  "telegram-off": "Вхід через Telegram на сервері вимкнено",
  off: "Цей режим зараз вимкнено",
  "old-rules": "Гра і сервер різних версій. Онови сторінку",
  busy: "Забагато запитів. Спробуй за хвилину",
  server: "На сервері сталася помилка",
};

export const refusalText = (error: unknown): string => REFUSAL_TEXT[error instanceof ApiError ? error.reason : "server"];
