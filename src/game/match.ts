import { Bot } from "./ai/bot";
import { seeded } from "./ai/random";
import { buildRoutes, type Route } from "./ai/route";
import { type CarDef, carOf, SHERSHEN } from "./content/cars";
import { assignPaints, type PaintId } from "./content/paints";
import { botOf, DEFAULT_LEVEL, type LevelId, PLAYER, RIVALS, type TeamDef } from "./content/rivals";
import { loadoutOf } from "./content/upgrades";
import type { Loadout } from "./content/weapons";
import type { Racer, RacerEntry } from "./sim/racer";
import { Simulation } from "./sim/sim";
import type { Track } from "./sim/track";
import { type Commands, createCommands } from "./sim/types";

export const LAPS = 3;
export const COUNTDOWN_SECONDS = 3;

/** Заезд, каким его видят экран, звук и камера: гонка, испытание или сетевая гонка. */
export interface RaceLike {
  readonly sim: Simulation;
  /** Название и цвет каждой машины, по тем же номерам, что в sim.racers. */
  readonly teams: readonly TeamDef[];
  /** Машина этого игрока. */
  readonly player: Racer;
}

/** На чём и с чем выезжает игрок: уже с купленными улучшениями. */
export interface Setup {
  car: CarDef;
  loadout: Loadout;
}

export interface MatchOptions {
  /** Сложность соперников. */
  level?: LevelId;
  /** С какого места решётки стартует игрок, с 0. Обычно с последнего. */
  slot?: number;
  /** На трассе лежат предметы третьего слота. Без них — только для замеров. */
  items?: boolean;
}

/** Стартовый комплект: «Шершень», ракета и масло. */
export const STARTER: Setup = { car: SHERSHEN, loadout: loadoutOf("rocket", "oil") };

/**
 * Гонка целиком: игрок и три бота, старт с решётки, три круга, реванш.
 * Не знает про DOM, поэтому автогонки в тестах идут по тому же коду.
 */
export class Match implements RaceLike {
  readonly sim: Simulation;
  /** Команды по номерам машин. Игрок всегда первый. */
  teams: readonly TeamDef[] = [PLAYER, ...RIVALS];
  /** Маршруты трассы с гоночными линиями: по ним едут боты и накатан асфальт. */
  readonly routes: readonly Route[];
  private readonly commands: Commands[] = this.teams.map(createCommands);
  private bots: Bot[] = [];
  private seed: number;
  /** Что игрок возьмёт на следующий заезд. */
  private setup: Setup;
  /** Сложность на следующий заезд. */
  level: LevelId;
  private readonly slot: number;

  constructor(
    track: Track,
    seed: number,
    setup: Setup = STARTER,
    routes: readonly Route[] = buildRoutes(track),
    { level = DEFAULT_LEVEL, slot = RIVALS.length, items = true }: MatchOptions = {},
  ) {
    this.seed = seed;
    this.setup = setup;
    this.level = level;
    this.slot = slot;
    this.routes = routes;
    this.sim = new Simulation(track, this.lineUp(track), {
      laps: LAPS,
      countdown: COUNTDOWN_SECONDS,
      items,
    });
  }

  get player(): Racer {
    return this.sim.racers[0];
  }

  /** Машина и модули игрока на следующий заезд. */
  equip(setup: Setup): void {
    this.setup = setup;
  }

  /** Цвет игрока. Соперник с таким же цветом перекрашивается. */
  choosePaint(paint: PaintId): void {
    this.teams = assignPaints([PLAYER, ...RIVALS], paint);
  }

  /** Расставить машины и посадить новых водителей. */
  private lineUp(track: Track): RacerEntry[] {
    const random = seeded(this.seed);
    const { grid, id } = track.def;
    const slots = grid.filter((_, i) => i !== this.slot);
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [slots[i], slots[j]] = [slots[j], slots[i]];
    }
    this.bots = RIVALS.map((r) => {
      const { skill, fight } = botOf(r, this.level, id);
      return new Bot(this.routes, skill, random, fight);
    });
    return [
      { id: PLAYER.id, def: this.setup.car, grid: grid[this.slot], loadout: this.setup.loadout },
      ...RIVALS.map((r, i) => ({
        id: r.id,
        def: carOf(r.car),
        grid: slots[i],
        loadout: loadoutOf(r.fight.front, r.fight.trap),
      })),
    ];
  }

  /** Все соперники доехали, а игрок ещё нет: место уже известно, заезд можно закончить раньше. */
  get last(): boolean {
    const [me, ...rivals] = this.sim.racers;
    return me.race.finish === null && rivals.every((r) => r.race.finish !== null);
  }

  /** Сколько метров осталось игроку. */
  get toFinish(): number {
    const { sim, player } = this;
    return sim.laps * sim.track.main.length - player.distance;
  }

  /** Один такт. Кто финишировал, тем больше никто не управляет. */
  step(player: Commands): void {
    const { sim, commands } = this;
    if (sim.countdown === 0) {
      const { racers, arsenal } = sim;
      this.bots.forEach((bot, i) => {
        if (racers[i + 1].race.finish === null) bot.drive(racers[i + 1], racers, commands[i + 1], arsenal);
      });
    }
    Object.assign(commands[0], player);
    sim.step(commands);
  }

  /** Реванш: та же трасса, новая расстановка и новые решения ботов. */
  restart(seed = this.seed + 1): void {
    this.seed = seed;
    this.sim.restart(this.lineUp(this.sim.track));
  }
}
