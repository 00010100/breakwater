import { DRIFT } from "../content/drift";
import { clamp, localVelocity } from "./car";
import type { Push } from "./fighter";
import { atan2 } from "./math";
import type { StateIO } from "./state";
import type { CarState, Commands } from "./types";

/** Как занос меняет сцепление: сила, которая держит вбок, скорость поворота носа и потери хода боком. */
export interface Loose {
  grip: number;
  turn: number;
  drag: number;
  /** Какая доля хода, погашенного вбок, возвращается вперёд. */
  keep: number;
}

/** Что под машиной: куда и насколько гнётся дорога и едет ли машина вперёд по ней. */
export interface Bend {
  /** Кривизна, 1/м. Плюс — поворот вправо. */
  curvature: number;
  onward: boolean;
}

const CALM: Push = { thrust: 1, top: 1 };

/**
 * Что с заносом случилось в этом такте. Начался (go), кончился ускорением (won)
 * или не вышел, и тогда почему: тормоз короче или длиннее нужного, мала
 * скорость, руль прямо, дорога прямая, развернуло, руль увели навстречу, не
 * сорвалась, помешали борт или масло, выровнялась рано.
 */
export type DriftNote = "go" | "won" | "short" | "long" | "slow" | "wheel" | "straight" | "spun" | "counter" | "weak" | "rough" | "early";

/**
 * Дрифт одной машины. Короткое нажатие тормоза в повороте срывает её в занос,
 * дальше угол держит руль. За управляемое скольжение копится ускорение, оно
 * включается само, когда машина выровнялась. Один поворот — одно ускорение.
 */
export class Drift {
  /** Дрифт в этом заезде разрешён. */
  readonly on: boolean;
  /** Сколько секунд держат тормоз. -1 — нажали не там или передержали. */
  private pressed = 0;
  /** Куда занос: 1 — вправо, -1 — влево, 0 — машина едет обычно. */
  way = 0;
  /** Сколько секунд управляемого скольжения накоплено. */
  time = 0;
  /** Сколько секунд прошло с входа, пока машина ещё не сорвалась. -1 — уже скользит. */
  private waiting = 0;
  private calm = 0;
  /** Сколько ещё секунд работает ускорение и какого оно уровня. */
  boost = 0;
  private won = 0;
  /** За поворот в эту сторону уже заплачено. */
  private paid = 0;
  /** Для подсказок. На ход машины не влияет, поэтому в снимок не идёт. */
  note: DriftNote | null = null;

  constructor(on: boolean) {
    this.on = on;
  }

  /** Машина уже скользит, а не только собирается. */
  get sliding(): boolean {
    return this.way !== 0 && this.waiting < 0;
  }

  /** Уровень, который машина уже накопила: 0, 1 или 2. */
  get level(): number {
    return this.way === 0 ? 0 : DRIFT.stages.filter((s) => this.time >= s.hold).length;
  }

  /** Уровень ускорения, которое работает сейчас. */
  get running(): number {
    return this.boost > 0 ? this.won : 0;
  }

  /** Ускорение после заноса. */
  get push(): Push {
    return this.boost > 0 ? DRIFT.stages[this.won - 1] : CALM;
  }

  /** Сорвать занос: накопленное пропадает. Ускорение, которое уже работает, остаётся. */
  spoil(why: DriftNote = "rough"): void {
    if (this.way !== 0) this.note = why;
    this.way = 0;
    this.time = 0;
    this.calm = 0;
    this.pressed = -1;
  }

  /** Такт в воздухе: занос не копится и не срывается, а ускорение, которое уже работает, тратится. */
  fly(dt: number): void {
    this.note = null;
    this.boost = Math.max(0, this.boost - dt);
  }

  /** Начало такта. rough — машину сейчас ведёт не водитель: масло, мина, борт. true — занос начался. */
  step(car: CarState, cmd: Commands, bend: Bend, rough: boolean, dt: number): boolean {
    if (!this.on) return false;
    this.note = null;
    this.boost = Math.max(0, this.boost - dt);
    const { forward, lateral } = localVelocity(car);
    const side = Math.abs(bend.curvature) * DRIFT.radius >= 1 ? Math.sign(bend.curvature) : 0;
    if (side !== this.paid) this.paid = 0;
    if (rough || forward <= 0) this.spoil();
    if (this.way === 0) return this.enter(forward, cmd, side, dt);
    this.slide(forward, lateral, cmd, side, bend.onward, dt);
    return false;
  }

  private enter(forward: number, cmd: Commands, side: number, dt: number): boolean {
    const [least, most] = DRIFT.tap;
    if (cmd.brake) {
      if (this.pressed === 0 && forward < DRIFT.speed) [this.pressed, this.note] = [-1, "slow"];
      if (this.pressed >= 0) this.pressed += dt;
      return false;
    }
    const held = this.pressed;
    this.pressed = 0;
    // Такты не попадают ровно в границу: полтакта туда-сюда прощаем.
    if (held === 0) return false;
    const miss: DriftNote | null = held < 0 ? this.note : held < least - dt / 2 ? "short" : held > most + dt / 2 ? "long" : side === 0 ? "straight" : Math.abs(cmd.steer) < DRIFT.steer || Math.sign(cmd.steer) !== side ? "wheel" : null;
    this.note = miss;
    if (miss !== null || held < 0) return false;
    this.note = "go";
    this.way = side;
    this.time = 0;
    this.waiting = 0;
    this.calm = 0;
    return true;
  }

  private slide(forward: number, lateral: number, cmd: Commands, side: number, onward: boolean, dt: number): void {
    // Тормоз удерживают: это обычное торможение.
    this.pressed = cmd.brake ? this.pressed + dt : 0;
    const slip = atan2(-lateral * this.way, forward);
    if (this.pressed > DRIFT.tap[1]) return this.spoil("long");
    if (slip > DRIFT.spun) return this.spoil("spun");
    if (slip < -DRIFT.slip[0]) return this.spoil("counter");
    const [least, most] = DRIFT.slip;
    if (this.waiting >= 0) {
      this.waiting = slip >= least ? -1 : this.waiting + dt;
      if (this.waiting > DRIFT.patience) this.spoil("weak");
      return;
    }
    if (slip >= least && slip <= most && onward && side === this.way) this.time += dt;
    this.calm = Math.abs(slip) <= DRIFT.out ? this.calm + dt : 0;
    if (this.calm < DRIFT.calm - dt / 2) return;
    const { level } = this;
    this.note = level > 0 ? "won" : "early";
    if (level > 0 && this.paid !== this.way) {
      this.boost = DRIFT.stages[level - 1].seconds;
      this.won = level;
      this.paid = this.way;
    }
    this.way = 0;
    this.time = 0;
    this.calm = 0;
  }

  /** Сцепление в заносе. null — машина держит дорогу как обычно. */
  loose(car: CarState, grip: number): Loose | null {
    const { way } = this;
    if (way === 0) return null;
    const { turn, drag, keep, angle: [small, large], spring, least } = DRIFT;
    const effort = car.steer * way;
    // Руль отпущен или вывернут навстречу: шины снова держат, и машина выравнивается.
    if (effort < 0.1) return { grip, turn: 1, drag, keep };
    const { forward, lateral } = localVelocity(car);
    const slip = atan2(-lateral * way, forward);
    const want = small + (large - small) * clamp(effort, 0, 1);
    // На входе нос заходит внутрь резче: занос начинается сразу, а не через секунду.
    const kick = this.waiting >= 0 ? DRIFT.kick : turn;
    return { grip: clamp(Math.abs(forward * car.yawRate) + spring * (slip - want), least * grip, grip), turn: kick, drag, keep };
  }

  sync(io: StateIO): void {
    this.pressed = io.num(this.pressed);
    this.way = io.int(this.way + 1) - 1;
    this.time = io.num(this.time);
    this.waiting = io.num(this.waiting);
    this.calm = io.num(this.calm);
    this.boost = io.num(this.boost);
    this.won = io.int(this.won);
    this.paid = io.int(this.paid + 1) - 1;
  }
}
