import { Bot } from "./ai/bot";
import { seeded } from "./ai/random";
import { buildRoutes, type Route } from "./ai/route";
import { SHERSHEN } from "./content/cars";
import { assignPaints, type PaintId } from "./content/paints";
import { AUTOPILOT, PLAYER, RIVALS, type TeamDef } from "./content/rivals";
import { type Loadout, ROCKET, type TrapId, TRAPS } from "./content/weapons";
import type { Racer, RacerEntry } from "./sim/racer";
import { Simulation } from "./sim/sim";
import type { Track } from "./sim/track";
import { type Commands, createCommands } from "./sim/types";

export const LAPS = 3;
export const COUNTDOWN_SECONDS = 3;

const withTrap = (trap: TrapId): Loadout => ({ front: ROCKET, rear: TRAPS[trap] });

/**
 * Гонка целиком: игрок и три бота, старт с решётки, три круга, реванш.
 * Не знает про DOM, поэтому автогонки в тестах идут по тому же коду.
 */
export class Match {
  readonly sim: Simulation;
  /** Команды по номерам машин. Игрок всегда первый. */
  teams: readonly TeamDef[] = [PLAYER, ...RIVALS];
  /** Маршруты трассы с гоночными линиями: по ним едут боты и накатан асфальт. */
  readonly routes: readonly Route[];
  private readonly commands: Commands[] = this.teams.map(createCommands);
  private bots: Bot[] = [];
  private autopilot!: Bot;
  private seed: number;
  /** Что игрок возьмёт на следующий заезд. */
  private nextTrap: TrapId;

  constructor(track: Track, seed: number, trap: TrapId = "oil") {
    this.seed = seed;
    this.nextTrap = trap;
    this.routes = buildRoutes(track);
    this.sim = new Simulation(track, this.lineUp(track), {
      laps: LAPS,
      countdown: COUNTDOWN_SECONDS,
    });
  }

  get player(): Racer {
    return this.sim.racers[0];
  }

  /**
   * Сменить ловушку игрока. До зелёного сигнала она меняется сразу, иначе со
   * следующего заезда. Возвращает, сменилась ли она сейчас.
   */
  chooseTrap(trap: TrapId): boolean {
    this.nextTrap = trap;
    if (this.sim.countdown === 0) return false;
    this.player.fighter.loadout = withTrap(trap);
    return true;
  }

  /** Цвет игрока. Соперник с таким же цветом перекрашивается. */
  choosePaint(paint: PaintId): void {
    this.teams = assignPaints([PLAYER, ...RIVALS], paint);
  }

  /** Расставить машины и посадить новых водителей. Игрок стартует последним. */
  private lineUp(track: Track): RacerEntry[] {
    const random = seeded(this.seed);
    const { grid } = track.def;
    const slots = grid.slice(0, RIVALS.length);
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [slots[i], slots[j]] = [slots[j], slots[i]];
    }
    this.bots = RIVALS.map((r) => new Bot(this.routes, r.skill, random, r.fight));
    this.autopilot = new Bot(this.routes, AUTOPILOT, random);
    return [
      { id: PLAYER.id, def: SHERSHEN, grid: grid[RIVALS.length], loadout: withTrap(this.nextTrap) },
      ...RIVALS.map((r, i) => ({
        id: r.id,
        def: SHERSHEN,
        grid: slots[i],
        loadout: withTrap(r.fight.trap),
      })),
    ];
  }

  /** Один такт. После финиша машину игрока ведёт автопилот. */
  step(player: Commands): void {
    const { sim, commands } = this;
    if (sim.countdown === 0) {
      const { racers } = sim;
      const { traps } = sim.arsenal;
      this.bots.forEach((bot, i) => bot.drive(racers[i + 1], racers, commands[i + 1], traps));
      if (this.player.race.finish !== null) {
        this.autopilot.drive(this.player, racers, commands[0], traps);
      }
    }
    if (this.player.race.finish === null) Object.assign(commands[0], player);
    sim.step(commands);
  }

  /** Реванш: та же трасса, новая расстановка и новые решения ботов. */
  restart(seed = this.seed + 1): void {
    this.seed = seed;
    this.sim.restart(this.lineUp(this.sim.track));
  }
}
