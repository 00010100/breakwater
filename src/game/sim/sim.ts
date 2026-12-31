import RAPIER from "@dimforge/rapier2d-compat";
import { Arsenal } from "./arsenal";
import { Crates } from "./crates";
import { LEDGE_GROUPS, Racer, type RacerEntry, UPPER_GROUPS, WALL_GROUPS } from "./racer";
import { meets, REACH } from "./relief";
import { standings } from "./standings";
import type { StateIO } from "./state";
import type { Track } from "./track";
import type { CarState, Commands, WorldEvent } from "./types";

/** Фиксированный шаг симуляции. */
export const SIM_DT = 1 / 60;

let ready: Promise<void> | null = null;
/** Загрузить WASM физики. Вызвать один раз до создания симуляции. */
export const loadPhysics = (): Promise<void> => (ready ??= RAPIER.init());

export interface RaceOptions {
  /** Сколько кругов до финиша. */
  laps?: number;
  /** Отсчёт перед стартом, секунды. */
  countdown?: number;
  /** На трассе стоят ящики. */
  items?: boolean;
  /** Зерно гонки: от него зависит, что в ящиках. */
  seed?: number;
  /** Машины умеют дрифтовать. */
  drift?: boolean;
}

/** Заезд нескольких машин по одной трассе: общая физика, отсчёт, места. */
export class Simulation {
  readonly track: Track;
  readonly laps: number;
  tick = 0;
  /** Машины в том порядке, в котором их передали. */
  racers!: readonly Racer[];
  /** Те же машины по местам, первая — лидер. */
  order!: readonly Racer[];
  /** Ракеты и ловушки. */
  arsenal!: Arsenal;
  /** Ящики на дороге. */
  crates!: Crates;
  /** События последнего такта в точках трассы: пуски, взрывы. */
  events: WorldEvent[] = [];

  private entries!: readonly RacerEntry[];
  /** На трассе стоят ящики. */
  readonly items: boolean;
  private seed: number;
  drift: boolean;
  private readonly countdownTicks: number;
  private world!: RAPIER.World;
  private queue!: RAPIER.EventQueue;
  private byCollider!: Map<number, Racer>;

  constructor(track: Track, entries: readonly RacerEntry[], options: RaceOptions = {}) {
    this.track = track;
    this.laps = options.laps ?? Infinity;
    this.items = options.items ?? false;
    this.seed = options.seed ?? 0;
    this.drift = options.drift ?? false;
    this.countdownTicks = Math.round((options.countdown ?? 0) / SIM_DT);
    this.build(entries);
  }

  /** Мир физики и машины на решётке. Трасса уже построена и не меняется. */
  private build(entries: readonly RacerEntry[]): void {
    this.entries = entries;
    this.tick = 0;
    // Вид сверху: силы тяжести в плоскости нет.
    this.world = new RAPIER.World({ x: 0, y: 0 });
    this.world.timestep = SIM_DT;
    this.queue = new RAPIER.EventQueue(true);

    for (const wall of this.track.walls) {
      const pts = wall.closed ? [...wall.points, wall.points[0]] : wall.points;
      const vertices = new Float32Array(pts.flatMap((p) => [p.x, p.y]));
      // Стена односторонняя, дорога справа по ходу точек.
      const desc = RAPIER.ColliderDesc.polyline(vertices, null, RAPIER.PolylineFlags.ORIENTED)
        .setFriction(0.05)
        .setRestitution(0)
        .setCollisionGroups(wall.level === 1 ? UPPER_GROUPS : WALL_GROUPS);
      this.world.createCollider(desc);
    }
    for (const { a, b } of this.track.ledges) {
      const desc = RAPIER.ColliderDesc.polyline(new Float32Array([a.x, a.y, b.x, b.y]), null, RAPIER.PolylineFlags.ORIENTED);
      this.world.createCollider(desc.setFriction(0.05).setRestitution(0).setCollisionGroups(LEDGE_GROUPS));
    }

    this.racers = entries.map((e) => new Racer(this.world, this.track, e, this.laps, this.drift));
    this.byCollider = new Map(this.racers.map((r) => [r.collider, r]));
    this.order = standings(this.racers);
    this.crates = new Crates(this.track, this.racers, this.seed, this.items, this.laps);
    this.arsenal = new Arsenal(this.track, this.racers, this.crates, this.seed);
    this.events = [];
  }

  /** Две машины сталкиваются, только если их кузова на одной высоте. Со стенами разбираются группы. */
  private readonly floors: RAPIER.PhysicsHooks = {
    filterContactPair: (a, b) => {
      const [p, q] = [this.byCollider.get(a), this.byCollider.get(b)];
      return p && q && !meets(p.car, q.car, REACH.cars) ? null : RAPIER.SolverFlags.COMPUTE_IMPULSE;
    },
    filterIntersectionPair: () => true,
  };

  /**
   * Начать заново. Мир физики создаётся с нуля, поэтому от прошлого заезда
   * ничего не остаётся, а трасса и её модель используются те же.
   */
  restart(entries: readonly RacerEntry[] = this.entries, seed = this.seed, drift = this.drift): void {
    this.dispose();
    this.seed = seed;
    this.drift = drift;
    this.build(entries);
  }

  get time(): number {
    return this.tick * SIM_DT;
  }

  /** Сколько секунд осталось до старта. 0 — гонка идёт. */
  get countdown(): number {
    return Math.max(0, this.countdownTicks - this.tick) * SIM_DT;
  }

  /** Что летает и лежит на трассе: это видят все. */
  get field(): { traps: Arsenal["traps"]; rockets: Arsenal["rockets"]; rows: Crates["rows"]; charges: Arsenal["charges"] } {
    return { traps: this.arsenal.traps, rockets: this.arsenal.rockets, rows: this.crates.rows, charges: this.arsenal.charges };
  }

  /** Место машины, с 1. */
  placeOf(racer: Racer): number {
    return this.order.indexOf(racer) + 1;
  }

  /**
   * Один такт: команды → тяга, тормоз и сцепление, пуски и сбросы → физика →
   * попадания и касания ящиков → ворота и правила → заряды → предметы из ящиков →
   * места и прицелы.
   */
  step(commands: readonly Commands[]): void {
    for (const r of this.racers) r.events = [];
    this.events = [];
    this.tick += 1;
    // До зелёного сигнала машины стоят на решётке.
    if (this.tick <= this.countdownTicks) return;

    this.racers.forEach((r, i) => r.applyCommands(commands[i], SIM_DT));
    this.arsenal.use(commands, this.events);
    for (const r of this.racers) r.brace();
    if (this.track.relief) this.world.step(this.queue, this.floors);
    else this.world.step(this.queue);
    this.readCollisions();
    for (const r of this.racers) {
      r.resist();
      r.readBody();
    }
    this.arsenal.update(SIM_DT, this.events);
    this.racers.forEach((r, i) => r.finishStep(commands[i], SIM_DT, this.racers));
    this.crates.update(this.events);
    this.order = standings(this.racers);
    this.crates.revise(this.order);
    this.arsenal.aim();
  }

  /** Весь заезд: записать в снимок или восстановить из него. */
  sync(io: StateIO): void {
    this.tick = io.num(this.tick);
    for (const r of this.racers) r.sync(io);
    this.crates.sync(io);
    this.arsenal.sync(io);
    if (!io.reading) return;
    this.events = [];
    this.order = standings(this.racers);
    this.arsenal.aim();
  }

  private readCollisions(): void {
    this.queue.drainCollisionEvents((a, b, on) => {
      const ra = this.byCollider.get(a);
      const rb = this.byCollider.get(b);
      if (ra && rb) {
        if (!on) return;
        ra.onCar();
        rb.onCar();
      } else if (ra) {
        ra.onWall(b, on);
      } else if (rb) {
        rb.onWall(a, on);
      }
    });
  }

  dispose(): void {
    this.queue.free();
    this.world.free();
  }
}

export const cloneCar = (car: CarState): CarState => ({ ...car });
