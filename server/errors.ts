import type { Refusal } from "../src/online/protocol";

const STATUS: Record<Refusal, number> = {
  unauthorized: 401,
  "bad-request": 400,
  "not-found": 404,
  conflict: 409,
  refused: 422,
  "bad-run": 422,
  "bad-signature": 401,
  "telegram-off": 501,
  off: 501,
  "old-rules": 409,
  busy: 429,
  server: 500,
};

/** Отказ, который игра покажет игроку. extra уходит в ответ вместе с причиной. */
export class Refused extends Error {
  readonly reason: Refusal;
  readonly extra: object;

  constructor(reason: Refusal, extra: object = {}) {
    super(reason);
    this.reason = reason;
    this.extra = extra;
  }

  get status(): number {
    return STATUS[this.reason];
  }
}
