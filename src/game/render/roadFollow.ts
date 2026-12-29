import { type Vec2 } from "../sim/spline";
import { MAIN, pathOf, type Track } from "../sim/track";

/** Сколько дороги впереди машины усредняет камера, метры. Центр кадра вдвое ближе. */
const WINDOW = 28;
const WINDOW_POINTS = 8;
/** Участок, по которому считается медленный поворот: метры позади и впереди машины. */
const TURN_FROM = -40;
const TURN_TO = 110;
const TURN_POINTS = 16;
/** Мягкость пружин, 1/с. Меньше — спокойнее. */
const TRAVEL_RATE = 3.5;
const SWITCH_RATE = 2.2;
const AZIMUTH_RATE = 2.6;

/** Где машина на трассе и как быстро едет вдоль неё. */
export interface RoadSubject {
  track: Track;
  /** "main" или id ветки. */
  path: string;
  /** Метры по этому пути. */
  s: number;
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

/** Середина дороги впереди: мелкие изгибы и сдвиги машины поперёк в неё не попадают. */
function centreAhead(track: Track, id: string, s: number): Vec2 {
  let x = 0;
  let y = 0;
  for (let i = 0; i < WINDOW_POINTS; i++) {
    const p = roadAt(track, id, s + ((i + 0.5) * WINDOW) / WINDOW_POINTS);
    x += p.x / WINDOW_POINTS;
    y += p.y / WINDOW_POINTS;
  }
  return { x, y };
}

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Среднее направление длинного участка: S-поворот в нём почти не виден. */
function headingAround(track: Track, id: string, s: number): number {
  let angle = 0;
  let sum = 0;
  for (let i = 0; i < TURN_POINTS; i++) {
    const p = roadAt(track, id, s + TURN_FROM + ((TURN_TO - TURN_FROM) * i) / (TURN_POINTS - 1));
    const next = Math.atan2(p.tx, p.ty);
    angle = i === 0 ? next : angle + wrapAngle(next - angle);
    sum += angle;
  }
  return sum / TURN_POINTS;
}

/**
 * Точка кадра, которая едет по дороге, как по рельсам. Занос, удары и боковые
 * сдвиги двигают машину по экрану, а не весь мир под ней.
 */
export class RoadFollow {
  readonly focus: Vec2 = { x: 0, y: 0 };
  /** Среднее направление дороги, радианы. */
  heading = 0;
  private path = MAIN;
  private s = 0;
  private along = 0;
  /** Отставание кадра от машины вдоль дороги, метры. */
  private readonly travel = new Spring(TRAVEL_RATE);
  /** Разница между ветками, пока кадр переходит с одной на другую. */
  private readonly switchX = new Spring(SWITCH_RATE);
  private readonly switchY = new Spring(SWITCH_RATE);
  private readonly turn = new Spring(AZIMUTH_RATE);

  snap(car: RoadSubject): void {
    for (const spring of [this.travel, this.switchX, this.switchY, this.turn]) spring.settle();
    Object.assign(this, { path: car.path, s: car.s, along: car.along });
    this.heading = headingAround(car.track, car.path, car.s);
    Object.assign(this.focus, centreAhead(car.track, car.path, car.s));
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

    const centre = centreAhead(track, car.path, car.s + travel.value);
    this.focus.x = centre.x + this.switchX.value;
    this.focus.y = centre.y + this.switchY.value;

    // Пружина держит разницу между кадром и дорогой, а сама дорога уже сглажена.
    const target = headingAround(track, car.path, car.s + travel.value);
    this.turn.value = wrapAngle(this.heading - target);
    this.turn.relax(seconds);
    this.heading = target + this.turn.value;
  }

  /** Развилка: кадр остаётся на месте, сохраняет скорость и плавно переезжает на новую ветку. */
  private changePath(car: RoadSubject, from: number, to: number): void {
    const { track, along } = car;
    const old = centreAhead(track, this.path, from);
    const next = centreAhead(track, car.path, to);
    const oldStep = centreAhead(track, this.path, from + 1);
    const nextStep = centreAhead(track, car.path, to + 1);
    this.switchX.value += old.x - next.x;
    this.switchY.value += old.y - next.y;
    this.switchX.speed += (oldStep.x - old.x - nextStep.x + next.x) * along;
    this.switchY.speed += (oldStep.y - old.y - nextStep.y + next.y) * along;
  }
}
