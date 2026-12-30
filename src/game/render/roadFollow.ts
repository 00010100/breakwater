import { type Vec2 } from "../sim/spline";
import { MAIN, pathOf, type Track } from "../sim/track";

/** Отрезок дороги от машины, метры: минус — позади, плюс — впереди. */
export type Stretch = readonly [from: number, to: number];

/** Как кадр едет по дороге. */
export interface Ride {
  /** Участок, который кадр держит в центре. */
  centre: Stretch;
  /** Участок, по которому считается направление: чем длиннее, тем медленнее поворот. */
  heading: Stretch;
  /** Мягкость пружин, 1/с, меньше — спокойнее: поворот, переход на другую ветку, ход вдоль дороги и вбок. */
  turnRate: number;
  switchRate: number;
  travelRate: number;
  sideRate: number;
}

/** Так едут спокойные виды: S-поворот в направлении почти не виден. */
export const CALM_RIDE: Ride = { centre: [0, 28], heading: [-40, 110], turnRate: 2.6, switchRate: 2.2, travelRate: 3.5, sideRate: 2.4 };

const CENTRE_POINTS = 8;
/** Через столько метров берём направление дороги. */
const HEADING_STEP = 10;

/** Где машина на трассе и как быстро едет вдоль неё. */
export interface RoadSubject {
  track: Track;
  /** "main" или id ветки. */
  path: string;
  /** Метры по этому пути. */
  s: number;
  /** Сдвиг вправо от середины дороги, метры. */
  offset: number;
  /** Скорость вдоль дороги, м/с. */
  along: number;
}

/** Пружина без колебаний. Ход точный, поэтому результат не зависит от частоты кадров. */
class Spring {
  value = 0;
  speed = 0;
  private readonly rate: number;

  constructor(rate: number) {
    this.rate = rate;
  }

  settle(): void {
    this.value = 0;
    this.speed = 0;
  }

  /** Вернуть value к нулю за seconds. */
  relax(seconds: number): void {
    const push = this.speed + this.rate * this.value;
    const fade = Math.exp(-this.rate * seconds);
    this.value = (this.value + push * seconds) * fade;
    this.speed = (this.speed - this.rate * push * seconds) * fade;
  }
}

/** Точка дороги. За концом ветки и перед её началом продолжается главный путь. */
function roadAt(track: Track, id: string, s: number) {
  const branch = id === MAIN ? undefined : track.branches.find((b) => b.id === id);
  if (branch && s > branch.path.length) return track.main.at(branch.to + s - branch.path.length);
  if (branch && s < 0) return track.main.at(branch.from + s);
  return pathOf(track, id).at(s);
}

/** Середина участка дороги: мелкие изгибы и сдвиги машины поперёк в неё не попадают. */
function centreOf(track: Track, id: string, s: number, [from, to]: Stretch): Vec2 {
  let x = 0;
  let y = 0;
  for (let i = 0; i < CENTRE_POINTS; i++) {
    const p = roadAt(track, id, s + from + ((i + 0.5) * (to - from)) / CENTRE_POINTS);
    x += p.x / CENTRE_POINTS;
    y += p.y / CENTRE_POINTS;
  }
  return { x, y };
}

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Среднее направление участка дороги. */
function headingOf(track: Track, id: string, s: number, [from, to]: Stretch): number {
  const steps = Math.round((to - from) / HEADING_STEP);
  let angle = 0;
  let sum = 0;
  for (let i = 0; i <= steps; i++) {
    const p = roadAt(track, id, s + from + ((to - from) * i) / steps);
    const next = Math.atan2(p.tx, p.ty);
    angle = i === 0 ? next : angle + wrapAngle(next - angle);
    sum += angle;
  }
  return sum / (steps + 1);
}

/**
 * Точка кадра, которая едет по дороге, как по рельсам. Занос, удары и боковые
 * сдвиги двигают машину по экрану, а не весь мир под ней.
 */
export class RoadFollow {
  readonly focus: Vec2 = { x: 0, y: 0 };
  /** Среднее направление дороги, радианы. */
  heading = 0;
  /** Сглаженный сдвиг машины вправо от середины дороги, метры. */
  side = 0;
  /** Участок, который кадр держит в центре. Вид сзади меняет его вместе с дистанцией. */
  centre: Stretch;
  private readonly ride: Ride;
  private path = MAIN;
  private s = 0;
  private along = 0;
  /** Отставание кадра от машины вдоль дороги, метры. */
  private readonly travel: Spring;
  /** Разница между ветками, пока кадр переходит с одной на другую. */
  private readonly switchX: Spring;
  private readonly switchY: Spring;
  private readonly turn: Spring;
  private readonly sideways: Spring;

  constructor(ride: Ride) {
    this.ride = ride;
    this.centre = ride.centre;
    this.turn = new Spring(ride.turnRate);
    this.switchX = new Spring(ride.switchRate);
    this.switchY = new Spring(ride.switchRate);
    this.travel = new Spring(ride.travelRate);
    this.sideways = new Spring(ride.sideRate);
  }

  snap(car: RoadSubject): void {
    for (const spring of [this.travel, this.switchX, this.switchY, this.turn, this.sideways]) spring.settle();
    Object.assign(this, { path: car.path, s: car.s, along: car.along });
    this.heading = headingOf(car.track, car.path, car.s, this.ride.heading);
    this.side = car.offset;
    Object.assign(this.focus, centreOf(car.track, car.path, car.s, this.centre));
  }

  update(car: RoadSubject, seconds: number): void {
    const { track } = car;
    const { travel } = this;
    const moved = car.along * seconds;
    if (car.path === this.path) {
      let step = car.s - this.s;
      const whole = track.main.length;
      if (car.path === MAIN) step -= whole * Math.round(step / whole);
      travel.value -= step - moved;
    }
    // Скорость пружины считаем относительно машины: на ровном ходу отставания нет.
    travel.speed += this.along - car.along;
    travel.relax(seconds);
    this.switchX.relax(seconds);
    this.switchY.relax(seconds);
    if (car.path !== this.path) this.changePath(car, this.s + moved + travel.value, car.s + travel.value);
    Object.assign(this, { path: car.path, s: car.s, along: car.along });

    const centre = centreOf(track, car.path, car.s + travel.value, this.centre);
    this.focus.x = centre.x + this.switchX.value;
    this.focus.y = centre.y + this.switchY.value;

    // Пружина держит разницу между кадром и дорогой, а сама дорога уже сглажена.
    const target = headingOf(track, car.path, car.s + travel.value, this.ride.heading);
    this.turn.value = wrapAngle(this.heading - target);
    this.turn.relax(seconds);
    this.heading = target + this.turn.value;

    this.sideways.value = this.side - car.offset;
    this.sideways.relax(seconds);
    this.side = car.offset + this.sideways.value;
  }

  /** Где был бы кадр, если держать другой участок. Пружины при этом те же. */
  point(car: RoadSubject, centre: Stretch): Vec2 {
    const { x, y } = centreOf(car.track, car.path, car.s + this.travel.value, centre);
    return { x: x + this.switchX.value, y: y + this.switchY.value };
  }

  /** Развилка: кадр остаётся на месте, сохраняет скорость и плавно переезжает на новую ветку. */
  private changePath(car: RoadSubject, from: number, to: number): void {
    const { track, along } = car;
    const { centre } = this;
    const old = centreOf(track, this.path, from, centre);
    const next = centreOf(track, car.path, to, centre);
    const oldStep = centreOf(track, this.path, from + 1, centre);
    const nextStep = centreOf(track, car.path, to + 1, centre);
    this.switchX.value += old.x - next.x;
    this.switchY.value += old.y - next.y;
    this.switchX.speed += (oldStep.x - old.x - nextStep.x + next.x) * along;
    this.switchY.speed += (oldStep.y - old.y - nextStep.y + next.y) * along;
  }
}
