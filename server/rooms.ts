import { randomInt } from "node:crypto";
import { DEFAULT_LEVEL } from "../src/game/content/rivals";
import type { TrackId } from "../src/game/content/tracks";
import type { RoomRefusal, RoomRules } from "../src/online/room";
import { randomCode } from "./accounts";
import { Queue } from "./queue";
import { Room, type RoomWorld, type Series } from "./room";

export { type Entry, type Guest, type Line, type RaceRecord, Room, type RoomWorld, type Series } from "./room";

const CODE_LENGTH = 6;
const MAX_ROOMS = 200;
/** Больше гонок сразу одно ядро с запасом не ведёт: docs/online-0.5.md, раздел «Нагрузка». */
export const MAX_RACING = 40;
/** Такт длиннее шага таймера Node, поэтому проверяем вдвое чаще и сами держим ровный ход, мс. */
const BEAT_MS = 7;

/** Сколько времени занимают такты комнат: видно, далеко ли до предела сервера. */
export interface Load {
  rooms: number;
  racing: number;
  waiting: number;
  /** Сколько мс ушло на один проход по комнатам, в котором хоть одна сдвинулась: 95 и 99 из ста, худший. */
  p95: number;
  p99: number;
  worst: number;
  /** На сколько мс такт гонки начался позже своего времени. Больше шага гонки — сервер не успевает. */
  late95: number;
  late99: number;
}

/** Столько последних проходов помним. */
const MEMORY = 8000;
/** Последние замеры. */
class Recent {
  private values: number[] = [];

  add(value: number): void {
    this.values.push(value);
    if (this.values.length > 2 * MEMORY) this.values = this.values.slice(-MEMORY);
  }

  /** Меньше какого значения такая доля замеров. */
  at(share: number): number {
    const sorted = this.values.slice(-MEMORY).sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
  }

  clear(): void {
    this.values = [];
  }
}

/** Все комнаты этого сервера, очередь быстрой игры и часы, по которым они идут. */
export class Rooms {
  readonly queue = new Queue();
  /** Трассы быстрой игры. */
  quickTracks: readonly TrackId[] = [];
  private readonly rooms = new Map<string, Room>();
  private readonly world: RoomWorld;
  private readonly limit: number;
  private timer: NodeJS.Timeout | null = null;
  /** Сервер уходит: кого позвать, когда закроется последняя комната. */
  private drained: (() => void) | null = null;
  private readonly spent = new Recent();
  private readonly late = new Recent();

  /** limit — сколько гонок вести сразу. */
  constructor(world: RoomWorld, limit = MAX_RACING) {
    this.world = world;
    this.limit = limit;
  }

  get leaving(): boolean {
    return this.drained !== null;
  }

  /** Новая комната. null — сервер занят или уходит. */
  open(rules: RoomRules, now = performance.now(), quick = false, saved: { code: string; series: Series } | null = null): Room | null {
    if (this.drained || this.rooms.size >= MAX_ROOMS || this.going >= this.limit) return null;
    // Сохранённый кубок открывается под своим прежним кодом.
    let code = saved?.code ?? randomCode(CODE_LENGTH);
    while (this.rooms.has(code)) code = randomCode(CODE_LENGTH);
    const room = new Room(code, quick, rules, this.world, now, saved?.series ?? null);
    this.rooms.set(code, room);
    this.wake();
    return room;
  }

  private wake(): void {
    this.timer ??= setInterval(() => this.update(performance.now()), BEAT_MS);
  }

  find(code: string): Room | null {
    return this.rooms.get(code) ?? null;
  }

  /** Комната, где эта серия уже открыта. */
  withSeries(id: string): Room | null {
    return [...this.rooms.values()].find((r) => r.series?.id === id) ?? null;
  }

  /** Где профиль едет прямо сейчас. */
  racing(account: string): Room | null {
    return [...this.rooms.values()].find((r) => r.racing(account)) ?? null;
  }

  /** Профиль сел в другую комнату: прежние места, где он не едет, освобождаются. */
  vacate(account: string, except: Room | null, now: number): void {
    for (const room of this.rooms.values()) {
      if (room === except || room.series) continue;
      const seat = room.seatOf(account);
      if (seat >= 0) room.leave(seat, now);
    }
  }

  /** Встать в очередь быстрой игры. */
  wait(...waiter: Parameters<Queue["join"]>): RoomRefusal | null {
    if (this.drained) return "old-rules";
    this.queue.join(...waiter);
    this.wake();
    return null;
  }

  private match(now: number): void {
    for (let group = this.queue.take(now); group; group = this.queue.take(now)) {
      const track = this.quickTracks[randomInt(this.quickTracks.length)];
      const room = this.open({ track, cup: null, bots: true, level: DEFAULT_LEVEL, own: false }, now, true);
      for (const waiter of group) {
        const seat = room?.enter(waiter.guest, waiter.line, now) ?? "busy";
        if (room && typeof seat === "number") waiter.line.sit?.(room, seat);
        else waiter.line.say({ t: "no", reason: "busy" });
      }
      room?.begin(now);
    }
  }

  update(now: number): void {
    const from = performance.now();
    let moved = false;
    if (this.queue.size > 0) this.match(now);
    for (const [code, room] of this.rooms) {
      if (!room.closed) {
        const behind = performance.now() - from;
        const late = room.update(now);
        if (late !== null) this.late.add(late + behind);
        moved ||= late !== null;
      }
      if (room.closed) {
        this.rooms.delete(code);
        continue;
      }
      if (this.drained && !room.busy(now)) room.close("old-rules");
      else if (room.expired(now)) room.close("not-found");
      else continue;
      this.rooms.delete(code);
    }
    if (moved) this.spent.add(performance.now() - from);
    if (this.rooms.size > 0) return;
    if (this.queue.size === 0) this.rest();
    this.drained?.();
  }

  /** Сколько комнат сейчас едет: только они занимают процессор. */
  private get going(): number {
    return [...this.rooms.values()].filter((r) => r.driving).length;
  }

  get load(): Load {
    const { spent, late } = this;
    return { rooms: this.rooms.size, racing: this.going, waiting: this.queue.size, p95: spent.at(0.95), p99: spent.at(0.99), worst: spent.at(1), late95: late.at(0.95), late99: late.at(0.99) };
  }

  /** Начать замер заново. */
  forget(): void {
    this.spent.clear();
    this.late.clear();
  }

  /** Сервер обновляется: новых комнат нет, начатые гонки доезжают. Готово, когда комнат не осталось. */
  drain(now = performance.now()): Promise<void> {
    return new Promise((done) => {
      this.drained = done;
      this.queue.close("old-rules");
      this.update(now);
    });
  }

  /** Комнат нет: часы стоят и процессор не тратят. */
  private rest(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  close(): void {
    for (const room of this.rooms.values()) room.dispose();
    this.rooms.clear();
    this.rest();
  }
}
