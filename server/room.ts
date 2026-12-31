import { randomInt, randomUUID } from "node:crypto";
import { CUP_POINTS } from "../src/game/cup";
import { type CupId, cupDef } from "../src/game/content/cups";
import { REWARDS } from "../src/game/content/economy";
import { RIVALS } from "../src/game/content/rivals";
import type { TrackId } from "../src/game/content/tracks";
import type { SetupSpec } from "../src/game/content/upgrades";
import { SIM_DT } from "../src/game/sim/sim";
import { counted } from "../src/online/laps";
import type { Kit } from "../src/online/replay";
import {
  botEntrant,
  BREAK_SECONDS,
  type Entrant,
  equalSpec,
  type FromServer,
  type Look,
  MIN_HUMANS,
  type Payout,
  type RaceResult,
  type RaceStart,
  type ResultRow,
  type RoomPhase,
  type RoomRefusal,
  type RoomRules,
  SEATS,
  type SeatView,
  type SeriesRow,
  type SeriesView,
  SNAPSHOT_TICKS,
} from "../src/online/room";
import { unpackInputs } from "../src/online/wire";
import { type Finisher, LiveRace } from "./liveRace";

/** Соединение с одной игрой. Комната не знает, что под ним лежит сокет. */
export interface Line {
  say(message: FromServer): void;
  shot(bytes: Uint8Array<ArrayBuffer>): void;
  hangUp(): void;
  /** Быстрая игра посадила игрока в комнату. */
  sit?(room: Room, at: number): void;
}

export interface Guest {
  account: string;
  name: string;
  /** Вкладка: по ней возврат после обрыва отличается от второго окна. */
  tab: string;
  look: Look;
  /** Гараж серверного профиля: нужен, когда едут на своих машинах. */
  garage: SetupSpec;
}

/** Участник серии. Состав закреплён с первого этапа. */
export interface Entry {
  account: string | null;
  bot: string | null;
  name: string;
  points: number;
  /** Место на каждом этапе. null — за него ехал бот. */
  places: (number | null)[];
}

/** Серия: кубок в закрытой комнате. */
export interface Series {
  id: string;
  cup: CupId;
  /** Сколько этапов пройдено. */
  done: number;
  /** По местам в комнате. null — место так и осталось пустым. */
  entries: (Entry | null)[];
}

/** Готовый заезд: всё, что надо записать в базу. */
export interface RaceRecord {
  id: string;
  mode: "room" | "quick" | "room-cup";
  code: string;
  rules: RoomRules;
  start: RaceStart;
  /** Мс с начала эпохи. */
  startedAt: number;
  rows: (Finisher & { entrant: Entrant; account: string | null; place: number; points: number | null; reward: number })[];
  series: (Series & { over: boolean }) | null;
}

/** Что комнате нужно от сервера. */
export interface RoomWorld {
  kit(track: TrackId): Kit;
  /** Заезд начался: в базе он останется, даже если сервер упадёт. */
  begin(record: Omit<RaceRecord, "rows" | "series">): void;
  /** Записать заезд. Повторяет сам, пока не получится. Отдаёт, что изменилось у каждого игрока. */
  save(record: RaceRecord): Promise<ReadonlyMap<string, Payout>>;
}

interface Seat extends Guest {
  line: Line | null;
  ready: boolean;
  loaded: boolean;
  /** Когда пропала связь, мс. */
  goneAt: number;
  ping: number | null;
}

/** Столько ждём, пока у всех соберётся трасса. Дальше едем с теми, кто готов. */
const LOADING_MS = 25_000;
/** Столько место в лобби ждёт хозяина, а пустая комната — хоть кого-нибудь. */
const LOBBY_GONE_MS = 30_000;
const EMPTY_MS = 120_000;
/** Столько живёт комната, где никто не едет: дольше ссылка не действует. */
const IDLE_MS = 60 * 60_000;
/** Столько итоги остаются на экране, когда сервер обновляется, мс. */
const RESULTS_MS = 20_000;
/** Дольше гонка не идёт, секунды. */
const RACE_LIMIT_SECONDS = 600;
/** Сервер проспал больше этого — лишнее время пропускаем, а не догоняем, мс. */
const MAX_LAG_MS = 250;
/** Сколько миллисекунд за раз занимает досчёт ботов: соседние комнаты в это время едут. */
const RUSH_MS = 3;
const STEP_MS = SIM_DT * 1000;

/** Комната до четырёх человек: места, условия, готовность, заезды и кубок. */
export class Room {
  readonly code: string;
  readonly quick: boolean;
  rules: RoomRules;
  phase: RoomPhase = "lobby";
  /** Который час у комнаты, мс. */
  private now: number;
  /** Когда в комнате последний раз кто-то был, мс. */
  private aliveAt: number;
  /** Когда здесь последний раз что-то происходило, мс. */
  private movedAt: number;
  private readonly world: RoomWorld;
  private readonly seats: (Seat | null)[] = Array.from({ length: SEATS }, () => null);
  /** Профиль хозяина: он меняет условия. */
  private host: string | null = null;
  private start: RaceStart | null = null;
  /** Чьи машины в этом заезде, по их номерам. null — бот. */
  private riders: (string | null)[] = [];
  private startedAt = 0;
  private live: LiveRace | null = null;
  private races = 0;
  private loadingSince = 0;
  /** Когда должен пройти следующий такт, мс. */
  private nextAt = 0;
  private result: { rows: ResultRow[]; finishers: Finisher[]; state: RaceResult["state"]; payouts: ReadonlyMap<string, Payout> } | null = null;
  /** Когда стал известен итог, мс. */
  private resultAt = 0;
  private limitTold = false;
  /** Итогов, которые ещё пишутся в базу. */
  private saving = 0;
  /** Идёт кубок. */
  series: Series | null;
  /** Когда следующий этап начнётся сам, мс. null — ждём готовности. */
  private breakUntil: number | null = null;

  constructor(code: string, quick: boolean, rules: RoomRules, world: RoomWorld, now: number, series: Series | null = null) {
    this.code = code;
    this.quick = quick;
    this.rules = rules;
    this.world = world;
    this.now = this.aliveAt = this.movedAt = now;
    this.series = series;
    // Сохранённый кубок: места ждут своих.
    series?.entries.forEach((e, i) => {
      if (e?.account) this.seats[i] = { ...absent(e.account, e.name), goneAt: now };
    });
  }

  // ─── Места ────────────────────────────────────────────────────────────

  /** Сесть на своё место или на свободное. takeover — забрать своё место у другого окна. */
  enter(guest: Guest, line: Line, now: number, takeover = false): number | RoomRefusal {
    let at = this.seatOf(guest.account);
    const seat = this.seats[at];
    if (seat) {
      if (seat.line && seat.line !== line) {
        // Та же вкладка вернулась раньше, чем сервер заметил обрыв. Другая спрашивает разрешения.
        if (seat.tab !== guest.tab && !takeover) return "elsewhere";
        seat.line.say({ t: "no", reason: "taken" });
        seat.line.hangUp();
      }
      Object.assign(seat, guest, { line, loaded: false, ping: null, name: this.nameFor(guest.name, at) });
      const car = this.carOf(at);
      if (car >= 0) this.live?.handOver(car);
    } else {
      at = this.seats.indexOf(null);
      if (at < 0 || !this.resting || this.series || (this.quick && this.races > 0)) return "full";
      this.seats[at] = { ...guest, name: this.nameFor(guest.name, at), line, ready: false, loaded: false, goneAt: 0, ping: null };
    }
    this.host ??= guest.account;
    this.now = this.aliveAt = this.movedAt = now;
    this.tell();
    return at;
  }

  seatOf(account: string): number {
    return this.seats.findIndex((s) => s?.account === account);
  }

  /** Едет ли профиль сейчас в этой комнате. */
  racing(account: string): boolean {
    const car = this.carOf(this.seatOf(account));
    return car >= 0 && this.live !== null && !this.result && this.live.sim.racers[car].race.finish === null;
  }

  /** Имена в комнате различаются, даже если игроков зовут одинаково. */
  private nameFor(name: string, at: number): string {
    const same = this.seats.filter((s, i) => s !== null && i !== at && (s.name === name || s.name.startsWith(`${name} (`))).length;
    return same > 0 ? `${name} (${same + 1})` : name;
  }

  /** Номер машины этого места в нынешнем заезде. -1 — оно не едет. */
  private carOf(at: number): number {
    return this.start?.entrants.findIndex((e) => e.seat === at && !e.bot) ?? -1;
  }

  /** Сейчас можно собирать следующий заезд: лобби или итоги. */
  private get resting(): boolean {
    return this.phase === "lobby" || (this.phase === "race" && this.result !== null);
  }

  // ─── Условия и готовность ─────────────────────────────────────────────

  setRules(at: number, rules: RoomRules, now: number): void {
    if (this.quick || !this.resting || this.series || this.seats[at]?.account !== this.host) return;
    this.rules = rules;
    this.movedAt = now;
    // Согласие было на другие условия.
    for (const s of this.seats) if (s) s.ready = false;
    this.tell();
  }

  ready(at: number, ready: boolean, look: Look, garage: SetupSpec, now: number): void {
    const seat = this.seats[at];
    // Реванш просят из итогов: посреди гонки готовность ничего не значит.
    if (!seat || !this.resting) return;
    Object.assign(seat, { ready, look, garage });
    this.movedAt = now;
    this.prepare(now);
    this.tell();
  }

  private get present(): Seat[] {
    return this.seats.filter((s): s is Seat => s !== null && s.line !== null);
  }

  /** Все на месте и согласны, или перерыв между этапами кончился: собираем заезд. */
  private prepare(now: number): void {
    if (!this.resting) return;
    const { present } = this;
    if (present.length < MIN_HUMANS) return;
    const agreed = present.every((s) => s.ready);
    // В кубке отсутствующего ждут до конца перерыва, потом за него едет бот.
    const whole = this.seats.every((s) => s === null || s.line !== null);
    const over = this.breakUntil !== null && now >= this.breakUntil;
    if (this.series ? !((agreed && whole) || over) : !(agreed && whole)) return;
    this.begin(now);
  }

  /** Начать без готовности: быстрая игра собрала состав сама. */
  begin(now: number): void {
    const cup = this.series?.cup ?? this.rules.cup;
    const { tracks } = cupDef(cup);
    const number = (this.series?.done ?? 0) + 1;
    const entrants = this.lineUp();
    if (cup && !this.series) this.series = { id: randomUUID(), cup, done: 0, entries: this.entriesFor(entrants) };
    this.live?.dispose();
    this.live = null;
    this.result = null;
    this.limitTold = false;
    this.breakUntil = null;
    this.phase = "loading";
    this.loadingSince = this.movedAt = now;
    this.start = {
      n: ++this.races,
      race: randomUUID(),
      track: cup ? tracks[number - 1] : this.rules.track,
      level: this.rules.level,
      seed: randomInt(1, 1_000_000),
      entrants,
      rated: this.quick && entrants.length === SEATS && entrants.every((e) => !e.bot),
      own: this.rules.own,
      stage: cup ? { cup, number, of: tracks.length } : null,
    };
    this.riders = entrants.map((e) => (e.bot ? null : this.seats[e.seat]!.account));
    for (const s of this.seats) if (s) Object.assign(s, { ready: false, loaded: false });
    this.tell();
  }

  /** Кто поедет: люди на связи, боты на свободных местах и вместо пропавших. */
  private lineUp(): Entrant[] {
    const drift = this.present.some((s) => s.look.drift);
    const fixed = (i: number) => RIVALS.find((r) => r.id === this.series?.entries[i]?.bot);
    const spare = RIVALS.filter((r) => !this.series?.entries.some((e) => e?.bot === r.id));
    return this.seats.flatMap((s, seat): Entrant[] => {
      if (s?.line) {
        const { look, garage, name } = s;
        const spec = this.rules.own ? garage : equalSpec(look);
        return [{ id: `p${seat + 1}`, seat, name, bot: false, paint: look.paint, spec, drift: look.drift }];
      }
      const free = s === null && (this.series ? !fixed(seat) : !this.rules.bots);
      const bot = free ? undefined : (fixed(seat) ?? spare.shift());
      return bot ? [{ ...botEntrant(bot, seat, s?.name), drift }] : [];
    });
  }

  private entriesFor(entrants: readonly Entrant[]): (Entry | null)[] {
    return this.seats.map((s, seat) => {
      const e = entrants.find((q) => q.seat === seat);
      return e ? { account: s?.account ?? null, bot: s ? null : e.id, name: s?.name ?? e.name, points: 0, places: [] } : null;
    });
  }

  // ─── Заезд ────────────────────────────────────────────────────────────

  loaded(at: number, n: number, now: number): void {
    const seat = this.seats[at];
    if (!seat || n !== this.start?.n) return;
    // Вернулся посреди гонки или к итогам: показать, где все сейчас.
    const car = this.carOf(at);
    const shot = car >= 0 ? this.live?.snapshots()[car] : null;
    if (shot) seat.line?.shot(shot);
    if (this.phase !== "loading") return;
    seat.loaded = true;
    if (this.seats.every((s) => !s?.line || s.loaded)) this.go(now);
  }

  private go(now: number): void {
    this.live = new LiveRace(this.world.kit(this.start!.track), this.start!);
    this.startedAt = Date.now();
    this.phase = "race";
    this.nextAt = now;
    this.world.begin(this.head);
    this.tell();
  }

  /** Условия заезда для базы. */
  private get head(): Omit<RaceRecord, "rows" | "series"> {
    const start = this.start!;
    return { id: start.race, mode: start.stage ? "room-cup" : this.quick ? "quick" : "room", code: this.code, rules: this.rules, start, startedAt: this.startedAt };
  }

  press(at: number, bytes: Uint8Array): void {
    const inputs = unpackInputs(bytes);
    const car = this.carOf(at);
    if (inputs && car >= 0) this.live?.press(car, inputs.first, inputs.commands);
  }

  /** Последний на трассе не хочет доезжать. */
  retire(at: number): void {
    const car = this.carOf(at);
    if (car >= 0) this.live?.retire(car);
  }

  ping(at: number, ms: number): void {
    const seat = this.seats[at];
    if (seat) seat.ping = seat.ping === null ? ms : Math.round(seat.ping + (ms - seat.ping) * 0.3);
  }

  /** Связь пропала: место остаётся за игроком, машину ведёт автопилот. */
  lose(at: number, line: Line, now: number): void {
    const seat = this.seats[at];
    if (!seat || seat.line !== line) return;
    Object.assign(seat, { line: null, goneAt: now, ready: false, ping: null });
    this.rehost();
    this.tell();
  }

  /** Игрок вышел сам. Из начатого кубка место не пропадает: за него доедет бот. */
  leave(at: number, now: number): void {
    const seat = this.seats[at];
    if (!seat) return;
    const car = this.carOf(at);
    if (car >= 0) this.live?.quit(car);
    if (this.series) this.seats[at] = { ...absent(seat.account, seat.name), goneAt: now - LOBBY_GONE_MS };
    else this.seats[at] = null;
    this.aliveAt = now;
    this.rehost();
    this.tell();
  }

  /** Хозяин ушёл или пропал: условия меняет следующий, кто на связи. */
  private rehost(): void {
    if (this.present.some((s) => s.account === this.host)) return;
    this.host = this.present[0]?.account ?? this.host;
  }

  /** Отложить кубок: пройденные этапы уже в базе, места за всеми. */
  later(at: number): void {
    const seat = this.seats[at];
    if (!seat || !this.series || !this.resting || this.series.done === 0 || seat.account !== this.host) return;
    this.close("later");
  }

  /** Гонка идёт: сервер считает её такты. */
  get driving(): boolean {
    return this.live !== null && this.result === null;
  }

  get empty(): boolean {
    return this.present.length === 0;
  }

  /** Просрочена: в ней давно никого нет или давно ничего не происходит. */
  expired(now: number): boolean {
    if (!this.empty) this.aliveAt = now;
    if (this.saving > 0) return false;
    if (now - this.aliveAt > EMPTY_MS) return true;
    return this.resting && now - this.movedAt > IDLE_MS;
  }

  /** Гонка собирается, идёт, пишется или только что кончилась. Реванш будет уже на новом сервере, его не ждём. */
  busy(now: number): boolean {
    if (this.saving > 0) return true;
    if (this.phase === "lobby" || this.empty) return false;
    if (!this.result) return true;
    return now - this.resultAt < RESULTS_MS && !this.seats.some((s) => s?.ready);
  }

  /** Комнаты больше нет. */
  closed = false;

  /** Закрыть комнату и сказать игрокам почему. */
  close(reason: RoomRefusal): void {
    for (const s of this.seats) s?.line?.say({ t: "no", reason });
    this.closed = true;
    this.dispose();
  }

  // ─── Часы ─────────────────────────────────────────────────────────────

  /** Всё, что идёт по часам. Отдаёт, на сколько мс опоздал такт гонки. null — ни одного такта не было. */
  update(now: number): number | null {
    this.now = now;
    this.dropAbsent(now);
    if (this.phase === "loading") {
      if (now - this.loadingSince > LOADING_MS) this.go(now);
      return null;
    }
    if (this.breakUntil !== null && now >= this.breakUntil) {
      this.prepare(now);
      // Собралось меньше двоих: серия ждёт остальных сколько нужно.
      if (this.breakUntil !== null) {
        this.breakUntil = null;
        this.tell();
      }
    }
    const { live } = this;
    if (!live || this.result) return null;
    if (live.settled) {
      live.rush(RUSH_MS);
      if (live.complete) this.finish(live, now);
      return null;
    }
    const late = this.nextAt <= now ? now - this.nextAt : null;
    if (now - this.nextAt > MAX_LAG_MS) this.nextAt = now;
    while (this.live && !live.settled && this.nextAt <= now) {
      this.nextAt += STEP_MS;
      this.tick(live);
    }
    return late;
  }

  /** Место ушедшего из лобби освобождается. В кубке оно остаётся за ним. */
  private dropAbsent(now: number): void {
    if (!this.resting) return;
    this.seats.forEach((s, i) => {
      if (!s || s.line || now - s.goneAt <= LOBBY_GONE_MS || this.series) return;
      this.seats[i] = null;
      this.rehost();
      this.tell();
    });
  }

  private tick(live: LiveRace): void {
    const { sim } = live;
    if (sim.time > RACE_LIMIT_SECONDS) return this.stop();
    const news = live.step();
    if (news) for (const s of this.seats) s?.line?.say(news);
    const { limit } = live;
    if (limit !== null && !this.limitTold) {
      this.limitTold = true;
      for (const s of this.seats) s?.line?.say({ t: "limit", seconds: Math.round(limit) });
    }
    if (sim.tick % SNAPSHOT_TICKS !== 0 && !live.settled) return;
    const shots = live.snapshots();
    this.start!.entrants.forEach((e, car) => {
      const shot = shots[car];
      if (shot) this.seats[e.seat]?.line?.shot(shot);
    });
  }

  /** Гонка затянулась: возвращаемся в лобби. */
  private stop(): void {
    this.live?.dispose();
    this.live = null;
    this.phase = "lobby";
    this.tell();
  }

  // ─── Итог ─────────────────────────────────────────────────────────────

  private finish(live: LiveRace, now: number): void {
    const start = this.start!;
    const finishers = live.result;
    const rows = finishers.map((f, i) => {
      const entrant = start.entrants[f.car];
      const place = i + 1;
      return {
        ...f,
        entrant,
        place,
        account: this.riders[f.car],
        points: !start.stage || entrant.stands !== undefined ? null : CUP_POINTS[i],
        reward: entrant.bot || f.dnf ? 0 : REWARDS[i],
      };
    });
    if (this.series) this.score(this.series, rows);
    const record: RaceRecord = {
      ...this.head,
      rows,
      series: this.series && { ...structuredClone(this.series), over: this.series.done === start.stage!.of },
    };
    this.result = {
      rows: rows.map(({ entrant, place, time, dnf, laps, points }) => ({ seat: entrant.seat, name: entrant.stands ?? entrant.name, bot: entrant.bot, place, time, best: counted(laps), dnf, points })),
      finishers,
      state: "saving",
      payouts: new Map(),
    };
    this.resultAt = this.movedAt = now;
    if (this.series && !record.series!.over) this.breakUntil = now + BREAK_SECONDS * 1000;
    this.record(record);
    this.tell();
  }

  /** Очки за этап. Бот, который ехал за пропавшего, ему ничего не зарабатывает. */
  private score(series: Series, rows: RaceRecord["rows"]): void {
    series.done += 1;
    series.entries.forEach((entry, seat) => {
      const row = rows.find((r) => r.entrant.seat === seat);
      if (!entry || !row) return;
      entry.places.push(row.points === null ? null : row.place);
      entry.points += row.points ?? 0;
    });
  }

  private record(record: RaceRecord): void {
    const { result } = this;
    this.saving += 1;
    const settle = (change: Partial<NonNullable<typeof result>>) => {
      this.saving -= 1;
      if (result) Object.assign(result, change);
      if (this.result === result) this.tell();
    };
    void this.world.save(record).then(
      (payouts) => settle({ state: "saved", payouts }),
      () => settle({ state: "lost" }),
    );
    // Законченная серия больше не держит места: следующий кубок собирают заново.
    if (record.series?.over) {
      this.lastSeries = record.series;
      this.series = null;
    }
  }

  /** Последняя законченная серия: её таблицу ещё смотрят. */
  private lastSeries: Series | null = null;

  /** Рассказать всем, что в комнате. */
  private tell(): void {
    const { code, quick, rules, phase, start } = this;
    const seats = this.view;
    const next = this.breakUntil === null ? null : Math.max(0, Math.round((this.breakUntil - this.now) / 1000));
    this.seats.forEach((s, you) => s?.line?.say({ t: "room", code, quick, rules, phase, seats, you, start, result: this.resultFor(you), series: this.seriesFor(you), next }));
  }

  private get view(): SeatView[] {
    const spare = RIVALS.filter((r) => !this.series?.entries.some((e) => e?.bot === r.id));
    return this.seats.map((s, i): SeatView => {
      if (s) return { kind: "human", name: s.name, car: this.rules.own ? s.garage.car : s.look.car, ready: s.ready, online: s.line !== null, host: s.account === this.host, ping: s.ping };
      const fixed = RIVALS.find((r) => r.id === this.series?.entries[i]?.bot);
      const bot = fixed ?? (this.rules.bots && !this.series ? spare.shift() : undefined);
      return bot ? { kind: "bot", name: bot.name, car: bot.car } : { kind: "free" };
    });
  }

  private resultFor(you: number): RaceResult | null {
    const { result, start } = this;
    const mine = result?.finishers.find((f) => f.car === this.carOf(you));
    if (!result || !start || !mine) return null;
    const { laps, shots, feats } = mine;
    return { race: start.race, rows: result.rows, state: result.state, mine: result.payouts.get(this.seats[you]!.account) ?? null, laps, shots, feats };
  }

  private seriesFor(you: number): SeriesView | null {
    const series = this.series ?? (this.result ? this.lastSeries : null);
    return series && seriesView(series, you);
  }

  dispose(): void {
    for (const s of this.seats) s?.line?.hangUp();
    this.live?.dispose();
    this.live = null;
  }
}

const NOBODY: Look = { car: "", paint: "", front: "rocket", trap: "oil", drift: false };
/** Место, хозяина которого сейчас нет. */
const absent = (account: string, name: string): Seat => ({ account, name, tab: "", look: NOBODY, garage: equalSpec(NOBODY), line: null, ready: false, loaded: false, goneAt: 0, ping: null });

/** Места серии: номера мест в комнате, лучшие впереди. При равных очках выше тот, кто лучше приехал на последнем этапе. */
export function standings(entries: Series["entries"]): number[] {
  const last = (seat: number) => entries[seat]!.places.at(-1) ?? SEATS + 1;
  return entries.flatMap((e, seat) => (e ? [seat] : [])).sort((a, b) => entries[b]!.points - entries[a]!.points || last(a) - last(b));
}

export function seriesView({ id, cup, done, entries }: Series, you: number): SeriesView {
  const rows = standings(entries).map((seat): SeriesRow => {
    const { name, bot, points, places } = entries[seat]!;
    return { name, bot: bot !== null, me: seat === you, points, places };
  });
  return { id, cup, done, of: cupDef(cup).tracks.length, rows };
}
