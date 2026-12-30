import { Bot } from "./ai/bot";
import { seeded } from "./ai/random";
import type { Route } from "./ai/route";
import type { CarDef } from "./content/cars";
import { type PaintId, paintOf } from "./content/paints";
import { AUTOPILOT, PLAYER, type TeamDef } from "./content/rivals";
import { COUNTDOWN_SECONDS, LAPS, type RaceLike } from "./match";
import type { Racer } from "./sim/racer";
import { Simulation } from "./sim/sim";
import type { Track } from "./sim/track";
import { type Commands, createCommands } from "./sim/types";

/** Испытание: одна машина, три круга на время. Ни соперников, ни оружия, ни предметов. */
export class Trial implements RaceLike {
  readonly sim: Simulation;
  teams: readonly TeamDef[] = [PLAYER];
  private readonly routes: readonly Route[];
  private readonly commands = createCommands();
  private car: CarDef;
  private autopilot!: Bot;

  constructor(track: Track, car: CarDef, routes: readonly Route[]) {
    this.car = car;
    this.routes = routes;
    this.sim = new Simulation(track, [], { laps: LAPS, countdown: COUNTDOWN_SECONDS });
    this.restart();
  }

  get player(): Racer {
    return this.sim.racers[0];
  }

  choosePaint(paint: PaintId): void {
    this.teams = [{ ...PLAYER, color: paintOf(paint).color }];
  }

  /** Один такт. После финиша машину ведёт автопилот. */
  step(player: Commands): void {
    const { sim, commands } = this;
    if (this.player.race.finish === null) Object.assign(commands, player);
    else this.autopilot.drive(this.player, sim.racers, commands);
    commands.fire = false;
    commands.trap = false;
    commands.boost = false;
    sim.step([commands]);
  }

  restart(car: CarDef = this.car): void {
    this.car = car;
    this.autopilot = new Bot(this.routes, AUTOPILOT, seeded(1));
    this.sim.restart([{ id: PLAYER.id, def: car, grid: this.sim.track.def.grid[0] }]);
  }
}
