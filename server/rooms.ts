import { randomInt, randomUUID } from "node:crypto";
import type { LevelId } from "../src/game/content/rivals";
import type { TrackId } from "../src/game/content/tracks";
import { SIM_DT } from "../src/game/sim/sim";
import { type DuoCar, type DuoPhase, type DuoRefusal, type DuoSeat, type DuoStart, type FromServer, HUMANS, SNAPSHOT_TICKS } from "../src/online/duo";
import type { Kit } from "../src/online/replay";
import { unpackInputs } from "../src/online/wire";
import { randomCode } from "./accounts";
import { LiveRace } from "./liveRace";

/** Соединение с одной игрой. Комната не знает, что под ним лежит сокет. */
export interface Line {
  say(message: FromServer): void;
  shot(bytes: Uint8Array<ArrayBuffer>): void;
  hangUp(): void;
}

export interface Guest {
  account: string;
  name: string;
  car: DuoCar;
}

interface Seat extends Guest {
  /** С этим ключом игрок возвращается на своё место. */
  key: string;
  line: Line | null;
  ready: boolean;
  loaded: boolean;
  /** Когда пропала связь, мс. */
  goneAt: number;
}

const CODE_LENGTH = 6;
const MAX_ROOMS = 200;
/** Столько ждём, пока у обоих соберётся трасса. Дальше едем с тем, кто готов. */
const LOADING_MS = 25_000;
/** Столько место в лобби ждёт хозяина, а пустая комната — хоть кого-нибудь. */
const LOBBY_GONE_MS = 30_000;
const EMPTY_MS = 120_000;
/** После финиша обоих ещё столько секунд показываем, как доезжают боты. */
const AFTER_SECONDS = 30;
/** Столько итоги остаются на экране, когда сервер обновляется, мс. */
const RESULTS_MS = 20_000;
/** Дольше гонка не идёт, секунды. */
const RACE_LIMIT_SECONDS = 420;
/** Сервер проспал больше этого — лишнее время пропускаем, а не догоняем, мс. */
const MAX_LAG_MS = 250;
const STEP_MS = SIM_DT * 1000;

/** Комната на двоих: места, готовность и заезды один за другим. */
export class Room {
  readonly code: string;
  readonly track: TrackId;
  readonly level: LevelId;
  phase: DuoPhase = "lobby";
  /** Когда в комнате последний раз кто-то был, мс. */
  aliveAt: number;
  private readonly kit: Kit;
  private readonly seats: (Seat | null)[] = Array.from({ length: HUMANS }, () => null);
  private start: DuoStart | null = null;
  private live: LiveRace | null = null;
  private races = 0;
  private loadingSince = 0;
  /** Когда должен пройти следующий такт, мс. */
  private nextAt = 0;
  /** Сколько тактов прошло после финиша обоих. */
  private after = 0;
  /** Когда финишировали оба, мс. */
  private settledAt = 0;

  constructor(code: string, track: TrackId, level: LevelId, kit: Kit, now: number) {
    this.code = code;
    this.track = track;
    this.level = level;
    this.kit = kit;
    this.aliveAt = now;
  }

  /** Сесть на своё место по ключу или на свободное. */
  enter(guest: Guest, key: string | null, line: Line, now: number): number | DuoRefusal {
    let at = this.seats.findIndex((s) => s !== null && s.key === key && s.account === guest.account);
    if (at >= 0) {
      const seat = this.seats[at]!;
      // Та же игра открыта второй раз: место у последней.
      if (seat.line && seat.line !== line) {
        seat.line.say({ t: "no", reason: "taken" });
        seat.line.hangUp();
      }
      seat.line = line;
      seat.name = this.nameFor(guest.name, at);
    } else {
      at = this.seats.indexOf(null);
      if (at < 0 || this.phase !== "lobby") return "full";
      this.seats[at] = { ...guest, name: this.nameFor(guest.name, at), key: randomUUID(), line, ready: false, loaded: false, goneAt: 0 };
    }
    this.aliveAt = now;
    this.tell();
    return at;
  }

  /** Два окна одного профиля: имена всё равно должны различаться. */
  private nameFor(name: string, at: number): string {
    return this.seats.some((s, i) => s !== null && i !== at && s.name === name) ? `${name} (2)` : name;
  }

  ready(at: number, ready: boolean, car: DuoCar, now: number): void {
    const seat = this.seats[at];
    // Реванш просят из итогов: посреди своей гонки готовность ничего не значит.
    if (!seat || this.phase === "loading" || this.live?.sim.racers[at].race.finish === null) return;
    seat.ready = ready;
    seat.car = car;
    this.prepare(now);
    this.tell();
  }

  /** Оба готовы и прежняя гонка кончилась: собираем новую. */
  private prepare(now: number): void {
    if (this.live && !this.live.settled) return;
    if (!this.seats.every((s) => s?.ready && s.line)) return;
    this.live?.dispose();
    this.live = null;
    this.phase = "loading";
    this.loadingSince = now;
    const players = this.seats.map((s) => ({ ...s!.car, name: s!.name }));
    this.start = { n: ++this.races, track: this.track, level: this.level, seed: randomInt(1_000_000), players };
    for (const s of this.seats) Object.assign(s!, { ready: false, loaded: false });
  }

  loaded(at: number, n: number, now: number): void {
    const seat = this.seats[at];
    if (!seat || n !== this.start?.n) return;
    // Вернулся посреди гонки или к итогам: показать, где все сейчас.
    if (this.live) seat.line?.shot(this.live.snapshots()[at]);
    if (this.phase !== "loading") return;
    seat.loaded = true;
    if (this.seats.every((s) => s === null || s.loaded)) this.go(now);
  }

  private go(now: number): void {
    this.live = new LiveRace(this.kit, this.start!);
    this.phase = "race";
    this.nextAt = now;
    this.after = 0;
    this.tell();
  }

  press(at: number, bytes: Uint8Array): void {
    const inputs = unpackInputs(bytes);
    if (inputs) this.live?.press(at, inputs.first, inputs.commands);
  }

  /** Связь пропала: место остаётся за игроком, машину ведёт автопилот. */
  lose(at: number, line: Line, now: number): void {
    const seat = this.seats[at];
    if (!seat || seat.line !== line) return;
    seat.line = null;
    seat.goneAt = now;
    this.tell();
  }

  /** Игрок вышел сам. */
  leave(at: number, now: number): void {
    this.seats[at] = null;
    this.aliveAt = now;
    this.reopen();
    this.tell();
  }

  /** После гонки комната снова ждёт второго, если он ушёл. */
  private reopen(): void {
    if (this.phase === "lobby" || this.seats.every((s) => s !== null)) return;
    if (this.phase === "race" && this.live && !this.live.settled && this.seats.some((s) => s !== null)) return;
    this.live?.dispose();
    this.live = null;
    this.phase = "lobby";
  }

  get empty(): boolean {
    return this.seats.every((s) => s === null || s.line === null);
  }

  /** Просрочена: в ней давно никого нет. */
  expired(now: number): boolean {
    if (!this.empty) this.aliveAt = now;
    return now - this.aliveAt > EMPTY_MS;
  }

  /** Гонка собирается, идёт или только что кончилась. Реванш будет уже на новом сервере, его не ждём. */
  busy(now: number): boolean {
    if (this.phase === "lobby" || this.empty) return false;
    if (!this.live?.settled) return true;
    return now - this.settledAt < RESULTS_MS && !this.seats.some((s) => s?.ready);
  }

  /** Закрыть комнату и сказать игрокам почему. */
  close(reason: DuoRefusal): void {
    for (const s of this.seats) s?.line?.say({ t: "no", reason });
    this.dispose();
  }

  /** Всё, что идёт по часам. */
  update(now: number): void {
    if (this.phase === "lobby" || this.live?.settled) {
      const at = this.seats.findIndex((s) => s !== null && s.line === null && now - s.goneAt > LOBBY_GONE_MS);
      if (at >= 0) {
        this.seats[at] = null;
        this.reopen();
        this.tell();
      }
    }
    if (this.phase === "lobby") return;
    if (this.phase === "loading") {
      if (now - this.loadingSince > LOADING_MS) this.go(now);
      return;
    }
    if (now - this.nextAt > MAX_LAG_MS) this.nextAt = now;
    while (this.live && this.nextAt <= now) {
      this.nextAt += STEP_MS;
      this.tick(this.live, now);
    }
  }

  private tick(live: LiveRace, now: number): void {
    const { sim } = live;
    if (live.empty || this.after > AFTER_SECONDS / SIM_DT) return;
    if (sim.time > RACE_LIMIT_SECONDS) return this.stop();
    const news = live.step();
    if (news) for (const s of this.seats) s?.line?.say(news);
    if (sim.tick % SNAPSHOT_TICKS === 0 || live.empty) {
      const shots = live.snapshots();
      this.seats.forEach((s, i) => s?.line?.shot(shots[i]));
    }
    if (!live.settled) return;
    this.after += 1;
    if (this.after > 1) return;
    this.settledAt = now;
    this.reopen();
    this.prepare(now);
    this.tell();
  }

  /** Гонка затянулась: возвращаемся в лобби. */
  private stop(): void {
    this.live?.dispose();
    this.live = null;
    this.phase = "lobby";
    this.tell();
  }

  /** Рассказать обоим, что в комнате. */
  private tell(): void {
    const seats: DuoSeat[] = this.seats.map((s) => s && { name: s.name, ready: s.ready, online: s.line !== null });
    const { code, track, level, phase, start } = this;
    this.seats.forEach((s, you) => s?.line?.say({ t: "room", code, track, level, phase, seats, you, key: s.key, start }));
  }

  dispose(): void {
    for (const s of this.seats) s?.line?.hangUp();
    this.live?.dispose();
    this.live = null;
  }
}

/** Все комнаты этого сервера и часы, по которым они идут. */
export class Rooms {
  private readonly rooms = new Map<string, Room>();
  private timer: NodeJS.Timeout | null = null;
  /** Сервер уходит: кого позвать, когда закроется последняя комната. */
  private drained: (() => void) | null = null;

  /** Новая комната. null — сервер занят или уходит. */
  open(track: TrackId, level: LevelId, kit: Kit, now = performance.now()): Room | null {
    if (this.drained || this.rooms.size >= MAX_ROOMS) return null;
    let code: string;
    do code = randomCode(CODE_LENGTH);
    while (this.rooms.has(code));
    const room = new Room(code, track, level, kit, now);
    this.rooms.set(code, room);
    // Такт длиннее шага таймера Node, поэтому проверяем вдвое чаще и сами держим ровный ход.
    this.timer ??= setInterval(() => this.update(performance.now()), 7);
    return room;
  }

  find(code: string): Room | null {
    return this.rooms.get(code) ?? null;
  }

  update(now: number): void {
    for (const [code, room] of this.rooms) {
      room.update(now);
      if (this.drained && !room.busy(now)) room.close("old-rules");
      else if (room.expired(now)) room.dispose();
      else continue;
      this.rooms.delete(code);
    }
    if (this.rooms.size > 0) return;
    this.rest();
    this.drained?.();
  }

  /** Сервер обновляется: новых комнат нет, начатые гонки доезжают. Готово, когда комнат не осталось. */
  drain(now = performance.now()): Promise<void> {
    return new Promise((done) => {
      this.drained = done;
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
