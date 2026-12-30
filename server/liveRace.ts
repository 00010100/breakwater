import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { type BotSkill, botOf, type TeamDef } from "../src/game/content/rivals";
import type { Simulation } from "../src/game/sim/sim";
import { type Commands, createCommands } from "../src/game/sim/types";
import { buildDuo, DUO_BOTS, type DuoNews, type DuoStart, HUMANS } from "../src/online/duo";
import type { Kit } from "../src/online/replay";
import { type Driven, NO_MARGIN, StateWriter, writeHead } from "../src/online/wire";

/** Столько тактов без нажатий держим последние, потом машину ведёт автопилот. */
const SILENT_TICKS = 30;
/** Нажатия дальше этого вперёд не берём: столько запаса игре не нужно. */
const AHEAD_TICKS = 180;
/** Кто подменяет пропавшего игрока. Едет слабее всех ботов: обрыв связи не должен помогать. */
const SUBSTITUTE: BotSkill = { pace: 0.5, line: 0.5, reaction: 0.3, mistakes: 0, longWay: 0 };

/** Один игрок глазами гонки. */
interface Pilot {
  /** Нажатия, которые пришли заранее, по тактам. */
  queue: Map<number, Commands>;
  last: Commands;
  /** Сколько тактов подряд нажатий нет. */
  silent: number;
  /** Опоздавшие выстрел, ловушка, предмет и возврат: выполняются на ближайшем такте, а не пропадают. */
  owed: Pick<Commands, "fire" | "trap" | "boost" | "reset">;
  margin: number;
  substitute: Bot;
  auto: boolean;
}

const nothingOwed = () => ({ fire: false, trap: false, boost: false, reset: false });

/** Живая гонка на сервере: физика, боты и нажатия двух игроков. Не знает ни про сеть, ни про часы. */
export class LiveRace {
  readonly sim: Simulation;
  readonly teams: readonly TeamDef[];
  private readonly commands: Commands[];
  private readonly bots: Bot[];
  private readonly pilots: Pilot[];

  constructor({ track, routes }: Kit, start: DuoStart) {
    ({ sim: this.sim, teams: this.teams } = buildDuo(track, start));
    this.commands = this.sim.racers.map(createCommands);
    const random = seeded(start.seed + 1);
    this.bots = DUO_BOTS.map((b) => {
      const { skill, fight } = botOf(b, start.level, track.def.id);
      return new Bot(routes, skill, random, fight);
    });
    this.pilots = Array.from({ length: HUMANS }, () => ({
      queue: new Map(),
      last: createCommands(),
      silent: 0,
      owed: nothingOwed(),
      margin: NO_MARGIN,
      substitute: new Bot(routes, SUBSTITUTE, random),
      auto: false,
    }));
  }

  /** Нажатия игрока, начиная с такта first. Время и место машины игра не присылает. */
  press(seat: number, first: number, commands: readonly Commands[]): void {
    const pilot = this.pilots[seat];
    const { tick } = this.sim;
    commands.forEach((c, i) => {
      const at = first + i;
      if (at > tick + AHEAD_TICKS) return;
      if (at > tick) pilot.queue.set(at, c);
      else {
        const { owed } = pilot;
        pilot.owed = { fire: owed.fire || c.fire, trap: owed.trap || c.trap, boost: owed.boost || c.boost, reset: owed.reset || c.reset };
        // Руль опоздал, но игрок на связи: лучше такой, чем автопилот.
        pilot.last = { ...c, fire: false, trap: false, boost: false, reset: false };
        pilot.silent = 0;
      }
    });
    const margin = first + commands.length - 1 - tick;
    pilot.margin = pilot.margin === NO_MARGIN ? margin : Math.min(pilot.margin, margin);
  }

  /** Один такт. Возвращает события, если они были. */
  step(): DuoNews | null {
    const { sim, commands } = this;
    this.pilots.forEach((pilot, i) => this.steer(pilot, i));
    if (sim.countdown === 0) {
      this.bots.forEach((bot, i) => bot.drive(sim.racers[HUMANS + i], sim.racers, commands[HUMANS + i], sim.arsenal));
    }
    sim.step(commands);
    const cars = sim.racers.map((r) => r.events);
    if (sim.events.length === 0 && cars.every((e) => e.length === 0)) return null;
    return { t: "news", tick: sim.tick, world: sim.events, cars };
  }

  private steer(pilot: Pilot, seat: number): void {
    const { sim } = this;
    const racer = sim.racers[seat];
    const out = this.commands[seat];
    const tick = sim.tick + 1;
    const pressed = pilot.queue.get(tick);
    pilot.queue.delete(tick);
    pilot.silent = pressed ? 0 : pilot.silent + 1;
    if (pressed) pilot.last = { ...pressed, fire: false, trap: false, boost: false, reset: false };
    pilot.auto = sim.countdown === 0 && (racer.race.finish !== null || pilot.silent > SILENT_TICKS);
    if (pilot.auto) {
      pilot.substitute.drive(racer, sim.racers, out, sim.arsenal);
      return;
    }
    const { owed } = pilot;
    Object.assign(out, pressed ?? pilot.last);
    out.fire ||= owed.fire;
    out.trap ||= owed.trap;
    out.boost ||= owed.boost;
    out.reset ||= owed.reset;
    if (sim.countdown === 0) pilot.owed = nothingOwed();
  }

  /** Снимок для каждого игрока. Состояние у всех одно, запас нажатий у каждого свой. */
  snapshots(): Uint8Array<ArrayBuffer>[] {
    const { sim, pilots } = this;
    const state = new StateWriter();
    sim.sync(state);
    const body = state.done();
    const driven: Driven[] = this.commands.map((c, i) => ({ ...c, auto: pilots[i]?.auto ?? true }));
    return pilots.map((pilot) => {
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

  /** Оба игрока финишировали. */
  get settled(): boolean {
    return this.sim.racers.slice(0, HUMANS).every((r) => r.race.finish !== null);
  }

  /** Доехали все машины. */
  get empty(): boolean {
    return this.sim.racers.every((r) => r.race.finish !== null);
  }

  dispose(): void {
    this.sim.dispose();
  }
}
