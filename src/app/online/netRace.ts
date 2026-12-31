import type { TeamDef } from "../../game/content/rivals";
import type { RaceLike } from "../../game/match";
import type { Nudge } from "../../game/render/raceView";
import { SIM_DT, type Simulation } from "../../game/sim/sim";
import type { Racer } from "../../game/sim/racer";
import type { Track } from "../../game/sim/track";
import { type Commands, createCommands, noPresses, type SimEvent, type WorldEvent } from "../../game/sim/types";
import { buildRace, INPUT_TICKS, type RaceNews, type RaceStart, SNAPSHOT_TICKS } from "../../online/room";
import { roundSteer } from "../../online/inputs";
import { type Driven, NO_MARGIN, packInputs, readHead, StateReader } from "../../online/wire";

// Гонку считает сервер, но ответ от него идёт до 200 мс. Чтобы руль слушался
// сразу, игра едет впереди сервера на время пути: сама считает ту же физику со
// своими нажатиями. Приходит снимок — откатываемся к нему и заново проезжаем
// такты до текущего. Соперников эти такты ведём по их последним нажатиям.

/** Нажатия должны приходить на сервер раньше нужного хотя бы на столько тактов. */
const SPARE_TICKS = 2;
/** Дальше этого вперёд сервера не уезжаем: связи, похоже, нет. */
const MAX_AHEAD = 45;
/** Опаздываем хотя бы на столько тактов столько снимков подряд — догоняем рывком, а не плавно. */
const LATE = { ticks: -4, snapshots: 5 };
/** За сколько секунд поправка места сходит на нет, в e раз. */
const SMOOTH = { own: 0.1, rival: 0.14 };
/** Поправка больше этой — машину переставили, показываем сразу, метры. */
const JUMP_METRES = 7;
/** И по высоте: дальше уже другой этаж, метры. */
const JUMP_FLOOR = 2.5;
/** Насколько позже настоящего показываем соперников в режиме past, такты. */
const PAST_TICKS = SNAPSHOT_TICKS + 1;
/** Свои события, которые показываем сразу. Остальные называет сервер. */
const OWN: readonly SimEvent["type"][] = ["denied", "dumped", "touch", "bump", "return"];
const OWN_WORLD: readonly WorldEvent["type"][] = ["launch", "shot", "drop", "use"];
/** Подтверждение своего выстрела ищем среди показанных за столько тактов. */
const ECHO_TICKS = 40;

/** now — соперники там, где они должны быть сейчас. past — где их последним видел сервер, с плавным ходом между снимками. */
export type RivalView = "now" | "past";

interface Pose {
  x: number;
  y: number;
  z: number;
  heading: number;
}
const poseOf = ({ car }: Racer): Pose => ({ x: car.x, y: car.y, z: car.z, heading: car.heading });
const turn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

export interface NetStats {
  /** На сколько тактов игра впереди сервера. */
  ahead: number;
  /** Последняя поправка своей машины и худшая поправка соперника, метры. */
  own: number;
  rival: number;
  /** Сколько снимков пришло и сколько раз часы догоняли рывком. */
  snapshots: number;
  jumps: number;
}

/** Сетевая гонка глазами одного игрока. Не знает ни про сокеты, ни про экран. */
export class NetRace implements RaceLike {
  readonly n: number;
  readonly sim: Simulation;
  readonly teams: readonly TeamDef[];
  /** Поправки к месту машин на экране: в них прячутся рывки после снимков. */
  readonly nudges: Nudge[];
  /** С какой скоростью идут часы: чуть быстрее или медленнее, чтобы нажатия приходили вовремя. */
  rate = 1;
  /** Время пути до сервера и обратно, секунды. */
  delay = 0.1;
  view: RivalView = "now";
  readonly stats: NetStats = { ahead: 0, own: 0, rival: 0, snapshots: 0, jumps: 0 };
  /** Сервер подтвердил мой финиш. */
  finished = false;
  private readonly seat: number;
  private readonly send: (inputs: Uint8Array<ArrayBuffer>) => void;
  private readonly commands: Commands[];
  /** Мои нажатия, которых ещё нет в снимках. */
  private readonly mine = new Map<number, Commands>();
  private driven: Driven[];
  private fresh: Uint8Array | null = null;
  private news: RaceNews[] = [];
  /** Нажатия, которые ещё не ушли: несколько тактов едут одним письмом. */
  private batch: { first: number; commands: Commands[] } | null = null;
  /** За кем смотрит камера после своего финиша. null — за собой. */
  private watching: number | null = null;
  /** Свои выстрелы, уже показанные до ответа сервера. */
  private shown: { type: string; tick: number }[] = [];
  /** Недавний худший запас нажатий, такты. */
  private spare = SPARE_TICKS;
  /** Сколько снимков подряд нажатия сильно опаздывают. */
  private late = 0;
  /** До этого такта сервер ещё не видел, что часы переставили. */
  private quietUntil = 0;
  /** Где сервер видел машины, старые первыми. Для показа в прошлом. */
  private seen: { tick: number; poses: Pose[] }[] = [];
  private pastTick = 0;

  /** seat — номер машины этого игрока в заезде. */
  constructor(track: Track, start: RaceStart, seat: number, send: (inputs: Uint8Array<ArrayBuffer>) => void) {
    this.n = start.n;
    this.seat = seat;
    this.send = send;
    ({ sim: this.sim, teams: this.teams } = buildRace(track, start));
    // Себя игрок видит как «Ти», как в гонке с ботами.
    this.teams = this.teams.map((t, i) => (i === seat ? { ...t, name: "Ти" } : t));
    this.commands = this.sim.racers.map(createCommands);
    this.driven = this.sim.racers.map(() => ({ ...createCommands(), auto: false }));
    this.nudges = this.sim.racers.map(() => ({ x: 0, y: 0, z: 0, heading: 0 }));
  }

  get player(): Racer {
    return this.sim.racers[this.seat];
  }

  /** На кого смотрит камера. */
  get watched(): Racer {
    return this.sim.racers[this.watching ?? this.seat];
  }

  /** После финиша посмотреть на следующего из тех, кто ещё едет. false — смотреть не на кого. */
  watchNext(): boolean {
    const { racers } = this.sim;
    const from = this.watching ?? this.seat;
    const next = racers.map((_, i) => (from + 1 + i) % racers.length).find((i) => i !== this.seat && racers[i].race.finish === null);
    if (next === undefined) return false;
    this.watching = next;
    return true;
  }

  /** Имя того, на кого смотрим. null — на себя. */
  get watchedName(): string | null {
    return this.watching === null ? null : this.teams[this.watching].name;
  }

  /** Кроме меня все уже доехали. */
  get last(): boolean {
    return this.player.race.finish === null && this.sim.racers.every((r) => r === this.player || r.race.finish !== null);
  }

  /** Мою машину сейчас ведёт автопилот сервера. */
  get substituted(): boolean {
    return this.driven[this.seat].auto;
  }

  /** Снимок сервера. Применяется перед следующим тактом, важен только самый новый. */
  receive(snapshot: Uint8Array): void {
    this.fresh = snapshot;
  }

  hear(news: RaceNews): void {
    this.news.push(news);
  }

  /** Откатиться к последнему снимку и проехать заново до текущего такта. */
  settle(): void {
    const { fresh, sim, nudges } = this;
    if (!fresh) return;
    this.fresh = null;
    const now = sim.tick;
    const before = sim.racers.map(poseOf);
    const io = new StateReader(fresh);
    const { margin, driven } = readHead(io, sim.racers.length);
    this.driven = driven;
    sim.sync(io);
    this.finished = this.player.race.finish !== null;
    this.stats.snapshots += 1;
    this.stats.ahead = now - sim.tick;
    this.remember();
    for (const tick of this.mine.keys()) if (tick <= sim.tick) this.mine.delete(tick);

    const target = this.aim(now, sim.tick, margin);
    while (sim.tick < target) this.replay();
    this.stats.own = this.stats.rival = 0;
    sim.racers.forEach((racer, i) => {
      const nudge = nudges[i];
      const x = before[i].x + nudge.x - racer.car.x;
      const y = before[i].y + nudge.y - racer.car.y;
      const off = Math.hypot(before[i].x - racer.car.x, before[i].y - racer.car.y);
      if (racer === this.player) this.stats.own = off;
      else this.stats.rival = Math.max(this.stats.rival, off);
      const z = before[i].z + nudge.z - racer.car.z;
      // Машина оказалась на другом этаже: плавно она ехала бы сквозь мост.
      const jumped = Math.hypot(x, y) > JUMP_METRES || Math.abs(z) > JUMP_FLOOR || target !== now;
      nudge.x = jumped ? 0 : x;
      nudge.y = jumped ? 0 : y;
      nudge.z = jumped ? 0 : z;
      nudge.heading = jumped ? 0 : turn(racer.car.heading, before[i].heading + nudge.heading);
    });
  }

  /** До какого такта ехать после снимка. Заодно подправляет ход часов. */
  private aim(now: number, server: number, margin: number): number {
    const lead = Math.ceil(this.delay / SIM_DT) + SPARE_TICKS + 1;
    const ahead = now - server;
    if (margin !== NO_MARGIN && server >= this.quietUntil) {
      // Опоздание исправляем быстро, лишний запас отдаём не спеша: связь дрожит.
      // Одиночный провал связи часы не сбивает, после него всё приходит как раньше.
      this.spare = Math.max(this.spare - 2, Math.min(margin, this.spare + 0.05));
      this.late = margin <= LATE.ticks ? this.late + 1 : 0;
      this.rate = 1 + Math.min(0.06, Math.max(-0.02, (SPARE_TICKS - this.spare) * 0.012));
    }
    const late = this.late >= LATE.snapshots;
    if (ahead >= 1 && ahead <= MAX_AHEAD && !late) return now;
    this.stats.jumps += 1;
    this.quietUntil = server + 2 * lead;
    this.spare = SPARE_TICKS;
    this.late = 0;
    this.rate = 1;
    return Math.max(server + lead, late ? now + SPARE_TICKS - margin : 0);
  }

  /** Такт, который уже был на экране: события второй раз не показываем. */
  private replay(): void {
    this.steer(this.sim.tick + 1);
    this.sim.step(this.commands);
  }

  private steer(tick: number): void {
    this.commands.forEach((out, i) => {
      const own = i === this.seat && this.player.race.finish === null ? this.mine.get(tick) : undefined;
      const { steer, brake } = this.driven[i];
      Object.assign(out, own ?? { steer, brake, ...noPresses() });
    });
  }

  /** Новый такт. mine — мои нажатия, null — руки не на руле, машину ведёт сервер. */
  step(mine: Commands | null): void {
    const { sim, stats } = this;
    if (stats.snapshots === 0 || sim.tick - this.lastSeen > MAX_AHEAD) {
      // Сервер ещё не начал или связь пропала: ждём снимка на месте.
      sim.events = [];
      for (const r of sim.racers) r.events = [];
      return;
    }
    const tick = sim.tick + 1;
    if (mine) {
      const pressed = { ...mine, steer: roundSteer(mine.steer) };
      this.mine.set(tick, pressed);
      this.dispatch(tick, pressed);
    }
    this.steer(tick);
    sim.step(this.commands);
    this.pickEvents();
  }

  /** Письма уходят 30 раз в секунду. Одноразовое нажатие своей очереди не ждёт: ему важен каждый такт. */
  private dispatch(tick: number, pressed: Commands): void {
    const { batch } = this;
    // Часы переставили, и такты пошли не подряд.
    if (batch && batch.first + batch.commands.length !== tick) this.flush();
    this.batch ??= { first: tick, commands: [] };
    this.batch.commands.push(pressed);
    if (this.batch.commands.length >= INPUT_TICKS || pressed.fire || pressed.trap || pressed.boost || pressed.dump || pressed.reset) this.flush();
  }

  private flush(): void {
    if (this.batch) this.send(packInputs(this.batch.first, this.batch.commands));
    this.batch = null;
  }

  private get lastSeen(): number {
    return this.seen.at(-1)?.tick ?? 0;
  }

  /** Что показать и озвучить на этом такте: своё сразу, остальное по слову сервера. */
  private pickEvents(): void {
    const { sim, player, news } = this;
    const world = sim.events.filter((e) => "by" in e && e.by === player.id && OWN_WORLD.includes(e.type));
    const cars = sim.racers.map((r) => (r === player ? r.events.filter((e) => OWN.includes(e.type)) : []));
    for (const { type } of world) this.shown.push({ type, tick: sim.tick });
    for (const { tick, world: heard, cars: told } of news) {
      world.push(...heard.filter((e) => !this.echo(e, tick)));
      told.forEach((events, i) => cars[i].push(...events.filter((e) => i !== this.seat || !OWN.includes(e.type))));
    }
    this.news = [];
    this.shown = this.shown.filter((s) => s.tick > sim.tick - 2 * ECHO_TICKS);
    sim.events = world;
    sim.racers.forEach((r, i) => (r.events = cars[i]));
  }

  /** Сервер подтвердил выстрел, который игрок уже видел. */
  private echo(e: WorldEvent, tick: number): boolean {
    if (!("by" in e) || e.by !== this.player.id) return false;
    const i = this.shown.findIndex((s) => s.type === e.type && Math.abs(s.tick - tick) <= ECHO_TICKS);
    if (i < 0) return false;
    this.shown.splice(i, 1);
    return true;
  }

  /** Каждый кадр: поправки тают, соперники в режиме past едут между снимками. */
  ease(frameSeconds: number, alpha: number): void {
    this.nudges.forEach((nudge, i) => {
      const own = i === this.seat;
      if (!own && this.view === "past") return;
      const k = Math.exp(-frameSeconds / (own ? SMOOTH.own : SMOOTH.rival));
      nudge.x *= k;
      nudge.y *= k;
      nudge.z *= k;
      nudge.heading *= k;
    });
    if (this.view === "past") this.showPast(frameSeconds, alpha);
  }

  private remember(): void {
    this.seen.push({ tick: this.sim.tick, poses: this.sim.racers.map(poseOf) });
    if (this.seen.length > 20) this.seen.shift();
  }

  /** Плавный ход между двумя снимками, немного позади последнего. */
  private showPast(frameSeconds: number, alpha: number): void {
    const { seen, sim } = this;
    if (seen.length < 2) return;
    const goal = this.lastSeen - PAST_TICKS;
    this.pastTick += frameSeconds / SIM_DT;
    if (Math.abs(goal - this.pastTick) > 12) this.pastTick = goal;
    else this.pastTick += (goal - this.pastTick) * 0.05;
    const next = Math.max(1, seen.findIndex((s) => s.tick >= this.pastTick));
    const [a, b] = [seen[next - 1], seen[next]];
    const t = Math.min(1.5, Math.max(0, (this.pastTick - a.tick) / (b.tick - a.tick)));
    sim.racers.forEach((racer, i) => {
      if (i === this.seat) return;
      const { car } = racer;
      const [p, q] = [a.poses[i], b.poses[i]];
      const nudge = this.nudges[i];
      // Кадр рисуется между прошлым и текущим тактом: снимаем этот сдвиг.
      const back = (1 - alpha) * SIM_DT;
      nudge.x = p.x + (q.x - p.x) * t - (car.x - car.vx * back);
      nudge.y = p.y + (q.y - p.y) * t - (car.y - car.vy * back);
      nudge.z = p.z + (q.z - p.z) * t - (car.z - car.vz * back);
      nudge.heading = turn(car.heading - car.yawRate * back, p.heading + turn(p.heading, q.heading) * t);
    });
  }

  dispose(): void {
    this.sim.dispose();
  }
}
