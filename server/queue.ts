import { MIN_HUMANS, SEATS } from "../src/online/room";
import type { Guest, Line } from "./room";

/** Первые столько мс подбираем соперников близкого уровня, потом любых. */
const CLOSE_MS = 10_000;
/** И через столько предлагаем ехать с ботами. */
const OFFER_MS = 20_000;
/** Насколько рейтинг может отличаться, чтобы уровень считался близким. */
const CLOSE_RATING = 150;

export interface Waiter {
  guest: Guest;
  rating: number;
  line: Line;
  since: number;
  /** Согласен ехать с ботами. */
  agreed: boolean;
}

/** Быстрая игра: одна очередь на всех, трасса и режим её не делят. */
export class Queue {
  private waiters: Waiter[] = [];
  private told = "";

  get size(): number {
    return this.waiters.length;
  }

  /** Один профиль ждёт один раз: второе окно занимает место первого. */
  join(guest: Guest, rating: number, line: Line, now: number): void {
    const same = this.waiters.find((w) => w.guest.account === guest.account);
    if (same && same.line !== line) {
      same.line.say({ t: "no", reason: "taken" });
      same.line.hangUp();
    }
    this.waiters = this.waiters.filter((w) => w !== same);
    this.waiters.push({ guest, rating, line, since: same?.since ?? now, agreed: false });
    this.tell(now);
  }

  leave(line: Line, now: number): void {
    const before = this.waiters.length;
    this.waiters = this.waiters.filter((w) => w.line !== line);
    if (this.waiters.length !== before) this.tell(now);
  }

  /** Профиль сел в комнату в другом окне: ждать ему больше нечего. */
  drop(account: string, now: number): void {
    const waiter = this.waiters.find((w) => w.guest.account === account);
    if (!waiter) return;
    waiter.line.say({ t: "no", reason: "taken" });
    waiter.line.hangUp();
    this.leave(waiter.line, now);
  }

  agree(line: Line, now: number): void {
    const waiter = this.waiters.find((w) => w.line === line);
    if (!waiter || !this.offering(now)) return;
    waiter.agreed = true;
    this.tell(now);
  }

  /** Людей хватает на гонку, но не на полную решётку, и ждут они уже давно. */
  private offering(now: number): boolean {
    return this.waiters.length >= MIN_HUMANS && this.waiters.some((w) => now - w.since >= OFFER_MS);
  }

  /** Собранный состав или null. Вызывать, пока отдаёт составы. */
  take(now: number): Waiter[] | null {
    const group = this.four(now) ?? this.willing(now);
    if (!group) {
      this.tell(now);
      return null;
    }
    this.waiters = this.waiters.filter((w) => !group.includes(w));
    return group;
  }

  /** Четверо: дольше всех ждущий и ближайшие к нему по уровню. */
  private four(now: number): Waiter[] | null {
    for (const first of this.waiters) {
      const near = this.waiters
        .filter((w) => w !== first)
        .map((w) => ({ w, gap: Math.abs(w.rating - first.rating) }))
        .filter(({ w, gap }) => gap <= CLOSE_RATING || Math.max(now - w.since, now - first.since) >= CLOSE_MS)
        .sort((a, b) => a.gap - b.gap);
      if (near.length >= SEATS - 1) return [first, ...near.slice(0, SEATS - 1).map((n) => n.w)];
    }
    return null;
  }

  /** Двое или трое, которые согласились на ботов. Остальные ждут дальше. */
  private willing(now: number): Waiter[] | null {
    if (!this.offering(now)) return null;
    const agreed = this.waiters.filter((w) => w.agreed);
    // Кто-то ещё думает: согласных он задержит не дольше второго такого же срока.
    const waited = this.waiters.length === agreed.length || agreed.some((w) => now - w.since >= 2 * OFFER_MS);
    return agreed.length >= MIN_HUMANS && waited ? agreed.slice(0, SEATS) : null;
  }

  private tell(now: number): void {
    const offer = this.offering(now);
    const agreed = this.waiters.filter((w) => w.agreed).length;
    const key = `${Math.floor(now / 1000)} ${this.waiters.length} ${offer} ${agreed}`;
    if (key === this.told) return;
    this.told = key;
    for (const w of this.waiters) w.line.say({ t: "queue", people: this.waiters.length, waited: Math.floor((now - w.since) / 1000), offer, agreed, mine: w.agreed });
  }

  close(reason: "old-rules"): void {
    for (const w of this.waiters) w.line.say({ t: "no", reason });
    for (const w of this.waiters) w.line.hangUp();
    this.waiters = [];
  }
}
