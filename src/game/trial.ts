import type { CarDef } from "./content/cars";
import { type PaintId, paintOf } from "./content/paints";
import { PLAYER, type TeamDef } from "./content/rivals";
import { COUNTDOWN_SECONDS, LAPS, type RaceLike } from "./match";
import type { Racer } from "./sim/racer";
import { Simulation } from "./sim/sim";
import type { Track } from "./sim/track";
import { type Commands, createCommands, noPresses } from "./sim/types";

/** Испытание: одна машина, три круга на время. Ни соперников, ни оружия, ни предметов. */
export class Trial implements RaceLike {
  readonly sim: Simulation;
  teams: readonly TeamDef[] = [PLAYER];
  private readonly commands = createCommands();
  private car: CarDef;

  constructor(track: Track, car: CarDef) {
    this.car = car;
    this.sim = new Simulation(track, [], { laps: LAPS, countdown: COUNTDOWN_SECONDS });
    this.restart();
  }

  get player(): Racer {
    return this.sim.racers[0];
  }

  choosePaint(paint: PaintId): void {
    this.teams = [{ ...PLAYER, color: paintOf(paint).color }];
  }

  /** Один такт. После финиша машина докатывается и исчезает. */
  step(player: Commands): void {
    const { sim, commands } = this;
    Object.assign(commands, player, noPresses(), { reset: player.reset });
    sim.step([commands]);
  }

  restart(car: CarDef = this.car): void {
    this.car = car;
    this.sim.restart([{ id: PLAYER.id, def: car, grid: this.sim.track.def.grid[0] }]);
  }
}
