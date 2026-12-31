import { Bot } from "../src/game/ai/bot";
import { Driver, type DriverOptions } from "../src/game/ai/driver";
import { seeded } from "../src/game/ai/random";
import { buildRoutes } from "../src/game/ai/route";
import { type CarDef, SHERSHEN } from "../src/game/content/cars";
import { ITEMS } from "../src/game/content/items";
import type { BotFight } from "../src/game/content/rivals";
import { TERMINAL_07 } from "../src/game/content/terminal07";
import { TRACKS } from "../src/game/content/tracks";
import { COMBAT, type RearDef, ROCKET, type TrapId, TRAPS } from "../src/game/content/weapons";
import { loadoutOf } from "../src/game/content/upgrades";
import { Match, STARTER } from "../src/game/match";
import type { Rocket } from "../src/game/sim/arsenal";
import type { Hull } from "../src/game/sim/contact";
import type { Vec2 } from "../src/game/sim/spline";
import type { Racer } from "../src/game/sim/racer";
import { Simulation } from "../src/game/sim/sim";
import { buildTrack } from "../src/game/sim/track";
import { type Commands, createCommands, type SimEvent } from "../src/game/sim/types";
import { speedway } from "../tools/speedway";

export { speedway };

export const track = buildTrack(TERMINAL_07);

/** Одна машина на пустой трассе, без отсчёта и финиша: для проверок вождения. */
export class Solo {
  readonly sim = new Simulation(track, [
    { id: "solo", def: SHERSHEN, grid: { at: -14, offset: 0 } },
  ]);
  readonly racer: Racer = this.sim.racers[0];

  get car() {
    return this.racer.car;
  }
  get def() {
    return this.racer.def;
  }
  get location() {
    return this.racer.location;
  }
  get race() {
    return this.racer.race;
  }
  get events() {
    return this.racer.events;
  }
  get wrongWay() {
    return this.racer.wrongWay;
  }
  get tick() {
    return this.sim.tick;
  }
  get time() {
    return this.sim.time;
  }
  shove(speed: number): void {
    this.racer.shove(speed);
  }
  step(cmd: Commands): void {
    this.sim.step([cmd]);
  }
}
export const newSim = () => new Solo();

/**
 * Водитель с кнопками: руль только «влево / прямо / вправо», команды
 * доходят с задержкой реакции. Ближе к человеку, чем точный автопилот.
 */
export const throughButtons = (reactionMs: number) => {
  const queue: Commands[] = [];
  const delay = Math.round((reactionMs / 1000) * 60);
  return (cmd: Commands): Commands => {
    queue.push({ ...cmd, steer: Math.abs(cmd.steer) < 0.25 ? 0 : Math.sign(cmd.steer) });
    return queue.length > delay ? queue.shift()! : createCommands();
  };
};

export function driveLaps(
  laps: number,
  options: Partial<DriverOptions> = {},
  filter: (cmd: Commands) => Commands = (c) => c,
  onStep?: (sim: Solo) => void,
): Solo {
  const sim = newSim();
  const driver = new Driver(track, SHERSHEN, options);
  const cmd = createCommands();
  while (sim.race.laps.length < laps && sim.time < laps * 70) {
    driver.drive(sim.car, sim.location, cmd);
    sim.step(filter(cmd));
    onStep?.(sim);
  }
  return sim;
}

/** Гонка с тремя ботами, где за игрока едет автопилот первого этапа. */
export class AutoRace {
  readonly match: Match;
  private driver = new Driver(track, SHERSHEN);
  private readonly cmd = createCommands();

  constructor(seed: number) {
    this.match = new Match(track, seed);
  }
  get racers() {
    return this.match.sim.racers;
  }
  get finished(): boolean {
    return this.racers.every((r) => r.race.finish !== null);
  }
  step(): void {
    const { player } = this.match;
    this.driver.drive(player.car, player.location, this.cmd);
    this.match.step(this.cmd);
  }
  /** Ехать, пока не выполнится условие, но не дольше limit секунд. */
  run(until: () => boolean, limit = 180, onStep?: () => void): this {
    while (!until() && this.match.sim.time < limit) {
      this.step();
      onStep?.();
    }
    return this;
  }
}

const routes = buildRoutes(track);

/** Гонка, где стреляют все: за игрока едет сильный бот с выбранной ловушкой. */
export class Battle {
  readonly match: Match;
  private readonly bot: Bot;
  private readonly cmd = createCommands();

  constructor(seed: number, trap: TrapId) {
    this.match = new Match(track, seed, { ...STARTER, loadout: loadoutOf("rocket", trap) });
    const skill = { pace: 0.75, line: 0.65, reaction: 0.15, mistakes: 0.5, longWay: 0 };
    const fight: BotFight = {
      front: "rocket",
      trap,
      aim: 0.2,
      straightOnly: false,
      reserve: 0,
      tail: 0.5,
      recharge: 0,
      notice: 0.9,
    };
    this.bot = new Bot(routes, skill, seeded(seed + 900), fight);
  }
  get racers() {
    return this.match.sim.racers;
  }
  get finished(): boolean {
    return this.racers.every((r) => r.race.finish !== null);
  }
  step(): void {
    const { sim, player } = this.match;
    if (sim.countdown === 0) this.bot.drive(player, sim.racers, this.cmd, sim.field);
    this.match.step(this.cmd);
  }
}

/** Все трассы игры, собранные один раз на файл тестов. */
export const TRACK_KITS = await Promise.all(
  TRACKS.map(async (info) => {
    const built = buildTrack(await info.load());
    return { id: info.id, name: info.name, track: built, routes: buildRoutes(built) };
  }),
);
export type TrackKit = (typeof TRACK_KITS)[number];

export { memoryStore } from "../src/app/store";

/** Игрок-бот на любой машине и трассе. strong — хорошо знает трассу. */
export function drive(match: Match, seed: number, strong = true, until = () => match.sim.racers.every((r) => r.race.finish !== null)): void {
  const skill = strong
    ? { pace: 0.75, line: 0.8, reaction: 0.15, mistakes: 0.5, longWay: 0 }
    : { pace: 0.62, line: 0.5, reaction: 0.2, mistakes: 1, longWay: 0.1 };
  const { front, rear } = match.player.fighter.loadout;
  const bot = new Bot(match.routes, skill, seeded(seed + 900), {
    front: front.kind,
    trap: rear.kind,
    aim: 0.25,
    straightOnly: false,
    reserve: 0,
    tail: 0.6,
    recharge: -1,
    notice: 0.9,
  });
  const cmd = createCommands();
  const { sim, player } = match;
  while (!until() && sim.time < 260) {
    if (sim.countdown === 0) bot.drive(player, sim.racers, cmd, sim.field);
    match.step(cmd);
  }
}

/** Ракета, которая уже летит: от носа машины вперёд. */
export const flying = (owner: Racer, homing: Racer | null = null): Rocket => {
  const { x, y, heading } = owner.car;
  const def = homing ? ITEMS.interceptor : ROCKET;
  return { id: 900, def, owner, x, y, px: x, py: y, z: 0, pz: 0, climb: 0, heading, seeker: homing !== null, homing, left: def.range, life: def.life };
};

/** Стоящая машина, у которой ловушка def ляжет серединой точно в at. */
export const dropper = (def: RearDef, at: Vec2, heading: number, body: CarDef = SHERSHEN): Pick<Hull, "car" | "def"> => {
  const back = body.length / 2 + def.behind + (def.kind === "oil" ? def.length / 2 : 0);
  const [x, y] = [at.x + Math.sin(heading) * back, at.y + Math.cos(heading) * back];
  return { def: body, car: { x, y, z: 0, vz: 0, air: 0, heading, vx: 0, vy: 0, yawRate: 0, steer: 0, throttle: 1, touchingWall: false, scrape: 0 } };
};

const idle = createCommands();
export const hold: Commands = { ...idle, brake: true };

export interface Spot {
  at: number;
  offset?: number;
  trap?: TrapId;
  def?: CarDef;
}

/** Машины стоят в заданных местах трассы, оружие уже разрешено. */
export class Shooting {
  readonly sim: Simulation;

  constructor(spots: readonly Spot[], road = speedway) {
    this.sim = new Simulation(
      road,
      spots.map((s, i) => ({
        id: `car${i}`,
        def: s.def ?? SHERSHEN,
        grid: { at: s.at, offset: s.offset ?? 0 },
        loadout: { front: ROCKET, rear: TRAPS[s.trap ?? "oil"] },
      })),
    );
    while (this.sim.racers[0].race.time < COMBAT.lockSeconds + 0.1) this.step();
  }
  get cars() {
    return this.sim.racers;
  }
  get rockets() {
    return this.sim.arsenal.rockets;
  }
  /** Кому команды не дали, тот стоит на тормозе. */
  step(...commands: (Commands | undefined)[]): void {
    this.sim.step(this.cars.map((_, i) => commands[i] ?? hold));
  }
  /** Ехать, пока не случится done. Возвращает события каждой машины. */
  until(done: () => boolean, limit = 6, ...commands: (Commands | undefined)[]): SimEvent[][] {
    const log: SimEvent[][] = this.cars.map(() => []);
    const end = this.sim.time + limit;
    while (this.sim.time < end) {
      this.step(...commands);
      this.cars.forEach((r, i) => log[i].push(...r.events));
      if (done()) break;
    }
    return log;
  }
}
