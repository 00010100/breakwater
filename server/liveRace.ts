import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { type BotSkill, botOf, RIVALS, type TeamDef } from "../src/game/content/rivals";
import { countFeats, countShots, type Feats, noFeats, noShots, type Shots } from "../src/game/shots";
import type { Racer } from "../src/game/sim/racer";
import { SIM_DT, type Simulation } from "../src/game/sim/sim";
import { type Commands, createCommands, noPresses, type Presses } from "../src/game/sim/types";
import { type LapLine, lapLine, toMs } from "../src/online/laps";
import type { Kit } from "../src/online/replay";
import { buildRace, LAST_SECONDS, type RaceNews, type RaceStart, RETURN_SECONDS } from "../src/online/room";
import { type Driven, NO_MARGIN, StateWriter, writeHead } from "../src/online/wire";

/** Столько тактов без нажатий держим последние, потом машину ведёт автопилот. */
const SILENT_TICKS = 30;
/** Столько тактов автопилота, и заезд уже не его: возвращаться поздно. */
const LOST_TICKS = RETURN_SECONDS / SIM_DT;
/** Нажатия дальше этого вперёд не берём: столько запаса игре не нужно. */
const AHEAD_TICKS = 180;
const LAST_TICKS = LAST_SECONDS / SIM_DT;
/** После финиша всех людей ботов досчитываем не дольше этого, такты. */
const RUSH_TICKS = 120 / SIM_DT;
/** Кто подменяет пропавшего игрока. Едет слабее всех ботов и оружия не трогает: обрыв связи не должен помогать. */
const SUBSTITUTE: BotSkill = { pace: 0.5, line: 0.5, reaction: 0.3, mistakes: 0, longWay: 0 };

/** Один игрок глазами гонки. */
interface Pilot {
  /** Нажатия, которые пришли заранее, по тактам. */
  queue: Map<number, Commands>;
  last: Commands;
  /** Сколько тактов подряд нажатий нет. */
  silent: number;
  /** Опоздавшие выстрел, ловушка, предмет и возврат: выполняются на ближайшем такте, а не пропадают. */
  owed: Presses;
  margin: number;
  substitute: Bot;
  auto: boolean;
  /** Не вернулся вовремя или не стал доезжать: места ему не положено, что бы ни сделала машина. */
  out: boolean;
}

/** Чем заезд кончился для одной машины. */
export interface Finisher {
  /** Номер машины в заезде. */
  car: number;
  /** Целые миллисекунды. null — не доехала. */
  time: number | null;
  dnf: boolean;
  laps: LapLine[];
  shots: Shots;
  feats: Feats;
}

/** Все одноразовые нажатия: что из них пришло хотя бы раз. */
const PRESSES = Object.keys(noPresses()) as (keyof Presses)[];
function addPresses(to: Presses, more: Presses): void {
  for (const key of PRESSES) to[key] ||= more[key];
}

/** Живая гонка на сервере: физика, боты и нажатия людей. Не знает ни про сеть, ни про часы. */
export class LiveRace {
  readonly sim: Simulation;
  readonly teams: readonly TeamDef[];
  private readonly commands: Commands[];
  /** По номерам машин: у людей пилоты, у ботов боты. */
  private readonly bots: (Bot | null)[];
  private readonly pilots: (Pilot | null)[];
  private readonly shots: Shots[];
  private readonly feats: Feats[];
  /** На каком такте заезд закончится для последнего. */
  private deadline = Infinity;
  /** Сколько тактов досчитано после финиша людей. */
  private rushed = 0;

  constructor({ track, routes }: Kit, start: RaceStart) {
    ({ sim: this.sim, teams: this.teams } = buildRace(track, start));
    this.commands = this.sim.racers.map(createCommands);
    const random = seeded(start.seed + 1);
    this.bots = start.entrants.map((e) => {
      const rival = e.bot && RIVALS.find((r) => r.id === e.id);
      if (!rival) return null;
      const { skill, fight } = botOf(rival, start.level, track.def.id);
      return new Bot(routes, skill, random, fight);
    });
    this.pilots = start.entrants.map((e) =>
      e.bot
        ? null
        : { queue: new Map(), last: createCommands(), silent: 0, owed: noPresses(), margin: NO_MARGIN, substitute: new Bot(routes, SUBSTITUTE, random), auto: false, out: false },
    );
    this.shots = start.entrants.map(noShots);
    this.feats = start.entrants.map(noFeats);
  }

  /** Нажатия игрока, начиная с такта first. Время и место машины игра не присылает. */
  press(car: number, first: number, commands: readonly Commands[]): void {
    const pilot = this.pilots[car];
    if (!pilot) return;
    const { tick } = this.sim;
    commands.forEach((c, i) => {
      const at = first + i;
      if (at > tick + AHEAD_TICKS) return;
      if (at > tick) pilot.queue.set(at, c);
      else {
        addPresses(pilot.owed, c);
        // Руль опоздал, но игрок на связи: лучше такой, чем автопилот.
        pilot.last = { ...c, ...noPresses() };
        pilot.silent = 0;
      }
    });
    const margin = first + commands.length - 1 - tick;
    pilot.margin = pilot.margin === NO_MARGIN ? margin : Math.min(pilot.margin, margin);
  }

  /** Новое соединение на том же месте: нажатия прежнего больше ничего не значат. */
  handOver(car: number): void {
    const pilot = this.pilots[car];
    if (!pilot) return;
    pilot.queue.clear();
    pilot.owed = noPresses();
    pilot.last = createCommands();
  }

  /** Человек ещё едет: не финишировал и не выбыл. */
  private racing(car: number): boolean {
    const pilot = this.pilots[car];
    return pilot !== null && !pilot.out && this.sim.racers[car].race.finish === null;
  }

  /** Последний на трассе не хочет доезжать. false — он не последний. */
  retire(car: number): boolean {
    if (!this.racing(car) || this.sim.racers.some((r, i) => i !== car && r.race.finish === null)) return false;
    this.pilots[car]!.out = true;
    return true;
  }

  /** Игрок вышел из гонки сам: машину доводит автопилот, место за ней не засчитывается. */
  quit(car: number): void {
    if (this.racing(car)) this.pilots[car]!.out = true;
  }

  /** Один такт. Возвращает события, если они были. */
  step(): RaceNews | null {
    const { sim, commands } = this;
    this.pilots.forEach((pilot, i) => pilot && this.steer(pilot, i));
    if (sim.countdown === 0) {
      this.bots.forEach((bot, i) => {
        const racer = sim.racers[i];
        if (bot && racer.race.finish === null) bot.drive(racer, sim.racers, commands[i], sim.field);
      });
    }
    sim.step(commands);
    const cars = sim.racers.map((r) => r.events);
    sim.racers.forEach((r, i) => {
      if (!this.pilots[i]) return;
      countShots(this.shots[i], r.id, r.events, sim.events);
      countFeats(this.feats[i], r.id, r.events, sim.events);
    });
    this.watchLast();
    if (sim.events.length === 0 && cars.every((e) => e.length === 0)) return null;
    return { t: "news", tick: sim.tick, world: sim.events, cars };
  }

  private steer(pilot: Pilot, car: number): void {
    const { sim } = this;
    const racer = sim.racers[car];
    const out = this.commands[car];
    const tick = sim.tick + 1;
    const pressed = pilot.queue.get(tick);
    pilot.queue.delete(tick);
    pilot.silent = pressed ? 0 : pilot.silent + 1;
    if (pressed) pilot.last = { ...pressed, ...noPresses() };
    const riding = sim.countdown === 0 && racer.race.finish === null;
    pilot.auto = riding && (pilot.out || pilot.silent > SILENT_TICKS);
    if (pilot.auto) {
      if (pilot.silent > LOST_TICKS) pilot.out = true;
      pilot.substitute.drive(racer, sim.racers, out, sim.field);
      return;
    }
    Object.assign(out, pressed ?? pilot.last);
    addPresses(out, pilot.owed);
    if (sim.countdown === 0) pilot.owed = noPresses();
  }

  /** Остался один человек: заезд не тянется вечно, и он видит, сколько у него есть. */
  private watchLast(): void {
    if (this.deadline < Infinity) {
      if (this.sim.tick >= this.deadline) this.pilots.forEach((p, i) => p && this.racing(i) && (p.out = true));
      return;
    }
    const going = this.sim.racers.flatMap((r, i) => (r.race.finish === null ? [i] : []));
    if (going.length === 1 && this.racing(going[0]) && this.sim.racers.length > 1) this.deadline = this.sim.tick + LAST_TICKS;
  }

  /** Сколько секунд осталось последнему. null — он ещё не один. */
  get limit(): number | null {
    return this.deadline === Infinity ? null : Math.max(0, this.deadline - this.sim.tick) * SIM_DT;
  }

  /** Снимок для каждой машины с человеком. Состояние у всех одно, запас нажатий у каждого свой. */
  snapshots(): (Uint8Array<ArrayBuffer> | null)[] {
    const { sim, pilots } = this;
    const state = new StateWriter();
    sim.sync(state);
    const body = state.done();
    const driven: Driven[] = this.commands.map((c, i) => ({ ...c, auto: pilots[i]?.auto ?? true }));
    return pilots.map((pilot) => {
      if (!pilot) return null;
      const head = new StateWriter();
      writeHead(head, { margin: pilot.margin, driven });
      pilot.margin = NO_MARGIN;
      const start = head.done();
      const out = new Uint8Array(start.length + body.length);
      out.set(start);
      out.set(body, start.length);
      return out;
    });
  }

  /** Все люди финишировали или выбыли. */
  get settled(): boolean {
    return this.pilots.every((p, i) => p === null || !this.racing(i));
  }

  /** Места известны все: доехали и боты. */
  get complete(): boolean {
    return this.settled && (this.rushed >= RUSH_TICKS || this.sim.racers.every((r, i) => r.race.finish !== null || this.pilots[i]?.out));
  }

  /** Людей на трассе уже нет: досчитать ботов быстрее настоящего, не дольше budget мс за раз. */
  rush(budget: number): void {
    const until = performance.now() + budget;
    while (!this.complete && performance.now() < until) {
      for (let i = 0; i < 10 && !this.complete; i++) {
        this.step();
        this.rushed += 1;
      }
    }
  }

  /** Итог по местам: сначала доехавшие, за ними остальные, выбывшие последними. */
  get result(): Finisher[] {
    const { sim } = this;
    const order = sim.order.map((r) => sim.racers.indexOf(r));
    const out = (car: number) => this.pilots[car]?.out === true;
    return [...order.filter((c) => !out(c)), ...order.filter(out)].map((car) => {
      const { race }: Racer = sim.racers[car];
      const dnf = out(car) || race.finish === null;
      return { car, time: dnf ? null : toMs(race.finish!), dnf, laps: race.laps.map(lapLine), shots: this.shots[car], feats: this.feats[car] };
    });
  }

  dispose(): void {
    this.sim.dispose();
  }
}
