import * as THREE from "three";
import { CarHold } from "./carHold";
import { CALM_RIDE, levelOf, type Ride, roadAt, RoadFollow, type RoadSubject, Spring } from "./roadFollow";
import { firstWall, type Track } from "../sim/track";

/**
 * Виды по порядку переключения.
 * iso — диагональ с одного угла: мир не вращается, машина крупно, трассы видно немного.
 * chase — низко и близко за машиной, виден горизонт, поворачивается вместе с дорогой.
 * calm, far, top — мир не вращается, отличаются масштаб и наклон.
 * slow — поворачивается медленно, по среднему направлению длинного участка.
 * turn — вид первых этапов: быстро поворачивается за каждым изгибом трассы.
 */
export const CAMERA_MODES = ["iso", "chase", "calm", "far", "top", "slow", "turn"] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

export const nextCamera = (mode: CameraMode): CameraMode =>
  CAMERA_MODES[(CAMERA_MODES.indexOf(mode) + 1) % CAMERA_MODES.length];

interface View {
  /** Высота видимой области, метры. */
  height: number;
  /** Наклон вниз от горизонта, градусы. Ниже 60 у машин видны борта, а не только крыша. */
  pitch: number;
}

const VIEWS: Record<Exclude<CameraMode, "chase">, View> = {
  iso: { height: 28, pitch: 37 },
  calm: { height: 52, pitch: 48 },
  far: { height: 68, pitch: 52 },
  top: { height: 56, pitch: 66 },
  slow: { height: 52, pitch: 50 },
  turn: { height: 40, pitch: 48 },
};

/** Вид chase: камера с перспективой низко за машиной. */
const CHASE = {
  /** Угол обзора по высоте, градусы. */
  fov: 52,
  /** Высота камеры на обычной дистанции, метры. */
  height: 4.4,
  /** Точка слежения на машине: дистанция меняется вдоль линии от неё к камере, метры. */
  focus: 1.2,
  /** Сколько метров дороги за машиной и насколько длинный её участок держит камеру. */
  back: 9.5,
  span: 3,
  /** Наклон вниз, градусы. На ровной дороге не меняется, поэтому горизонт стоит на месте. */
  pitch: 8.5,
  /** Какую долю уклона впереди повторяет взгляд, 0 — горизонт неподвижен и на склоне. */
  climb: 0.75,
  /** Какую долю бокового сдвига машины повторяет камера. */
  side: 0.85,
};
const CHASE_SLOPE = Math.tan(THREE.MathUtils.degToRad(CHASE.pitch));
/**
 * Машину снесло в шпильке почти под камеру или к краю кадра. Камера опускается,
 * чтобы колёса остались видны, и доворачивает, чтобы машина не ушла за край:
 * высота на метр до машины, ниже чего не опускаться и доля полукадра.
 */
const CHASE_HOLD = { slope: 0.56, lowest: 2, side: 0.74 };
/**
 * И сама камера, и точка взгляда едут над дорогой: борта, краны и контейнеры
 * на ней не стоят, поэтому камера никогда не окажется внутри них. Вблизи
 * пружины жёстче: после удара машина не должна уйти за край кадра.
 */
const CHASE_EYE: Ride = { ...CALM_RIDE, centre: [-CHASE.back - CHASE.span, -CHASE.back + CHASE.span], level: [-20, 4], switchRate: 4, travelRate: 10, sideRate: 6 };
const CHASE_LOOK: Ride = { ...CHASE_EYE, centre: [2, 20], level: [6, 46] };
/** Метров между серединами этих участков высоты. */
const CLIMB_RUN = 34;

/**
 * Привязка к машине: она стоит на своём месте экрана, а мир едет под ней. Кадр
 * уходит вперёд только на путь торможения, поэтому в поворотах машина почти
 * посередине, а на прямой видно дальше. Направление берём у дороги под
 * машиной: занос и руление мир не качают.
 */
const HOLD = {
  ride: { ...CALM_RIDE, heading: [-4, 8], level: [-20, 24], turnRate: 8, switchRate: 6, travelRate: 10 } satisfies Ride,
  /** Метров вперёд на квадрат скорости, предел и как мягко это меняется, 1/с. */
  ahead: 1 / 180,
  most: 7,
  rate: 4,
  /** Вид turn: на сколько машина ниже середины, доля кадра. Дальше кадр вперёд не уходит. */
  below: 0.2,
  /** Камера сзади остаётся над дорогой: просвет до борта и с какой доли её начинает придерживать. */
  edge: 1.4,
  soft: 0.7,
};

/** Дистанция вида сзади: доля обычной. Шаг и границы — для ползунка, колеса и клавиш. */
export const DISTANCE_RANGE = { min: 0.75, max: 1.4, step: 0.05 } as const;
export const DISTANCES = [
  { id: "near", name: "Близько", value: 0.75 },
  { id: "usual", name: "Стандарт", value: 1 },
  { id: "far", name: "Далеко", value: 1.4 },
] as const;
/** Привести к шагу и границам. Не число — обычная дистанция. */
export function snapDistance(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  const { min, max, step } = DISTANCE_RANGE;
  return Math.min(max, Math.max(min, Math.round(Math.round(value / step) * step * 100) / 100));
}
/** За столько секунд дистанция проходит две трети пути: весь переход занимает около 0,2 с. */
const ZOOM_SECONDS = 0.07;
/** Ближе этого камера не подойдёт, даже если дальше её заслоняет стена. */
const CLOSEST = 0.55;
/** «Динамічна камера»: на сколько градусов шире кадр на полном ходу и вместе с ускорением. */
const RUSH = { speed: 4, boost: 7, from: 0.6, seconds: 0.35 } as const;

/** Дистанция нового профиля. «Стандарт» — это по-прежнему 1,00. */
export const USUAL_DISTANCE = 1.15;

/** Самая большая дистанция не больше выбранной, с которой машину ничто не заслоняет. */
export function freeDistance(wanted: number, blocked: (distance: number) => boolean): number {
  for (let k = wanted; k > CLOSEST; k -= DISTANCE_RANGE.step) if (!blocked(k)) return k;
  return CLOSEST;
}

/** Сдвиг камеры вбок: она стоит сзади и правее машины, а не строго за ней. */
const SIDE_ANGLE = THREE.MathUtils.degToRad(22);
/** Вид iso: старт уходит по экрану вправо вверх. */
const ISO_ANGLE = Math.PI / 4;
/** Вид turn: упреждение по скорости в секундах и на сколько машина ниже центра, доля кадра. */
const LOOKAHEAD_SECONDS = 0.3;
const CAR_BELOW_CENTER = 0.11;
/** Вид turn: как быстро камера догоняет машину и поворот трассы, 1/с. */
const FOLLOW_RATE = 6;
const TURN_RATE = 3;
const DISTANCE = 120;
/** Дальше этого в виде chase ничего не рисуется: всё уже растворилось в дымке, метры. */
export const CHASE_FAR = 420;

export interface CameraSubject extends RoadSubject {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  /** Направление трассы чуть впереди машины, радианы. 0 — вдоль +y, по часовой стрелке. */
  trackHeading: number;
  /** Кузов: по нему видно, не зашла ли машина под кнопки. */
  body?: { heading: number; width: number; length: number };
}

/**
 * Нижние углы экрана, занятые кнопками, в долях ширины и высоты: где кончается
 * левый блок, где начинается правый и где верх каждого.
 */
export interface Guard {
  left: { edge: number; top: number };
  right: { edge: number; top: number };
}
/**
 * Машина ушла бы под кнопки — весь кадр сдвигается вбок, без поворота. Сдвиг
 * начинается заранее: margin — просвет до кнопок, above — высота над ними, доли
 * экрана. rate — как быстро кадр доезжает, 1/с.
 */
const DODGE = { margin: 0.012, above: 0.07, rate: 9 };
/** Крыша самой высокой машины, метры. */
const BODY_HEIGHT = 1.6;

/** Витрина в меню: машина на старте вполоборота, камера стоит. Метры от машины, угол обзора. */
const STAND = { ahead: 5.6, side: 5.2, height: 1.9, aim: 0.75, fov: 40 };

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** На сколько метров кадр впереди машины: примерно путь торможения. Назад — если едет назад. */
const leadOf = ({ along }: RoadSubject): number => Math.sign(along) * Math.min(HOLD.most, along * along * HOLD.ahead);

/** Прижать к пределу без излома: до мягкой доли число не меняется, дальше подходит к пределу всё медленнее. */
function within(value: number, limit: number): number {
  const from = limit * HOLD.soft;
  const over = Math.abs(value) - from;
  return over <= 0 ? value : Math.sign(value) * (from + (limit - from) * Math.tanh(over / (limit - from)));
}

/**
 * Камера заезда: вид сзади с перспективой, остальные без неё. Работает в координатах
 * симуляции (x/y, метры), в мир Three.js переводит только в самом конце.
 */
export class CameraRig {
  private readonly flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
  private readonly deep = new THREE.PerspectiveCamera(CHASE.fov, 1, 0.5, CHASE_FAR);
  private view: CameraMode;
  private aspect = 1;
  private readonly road = new RoadFollow(CALM_RIDE);
  private readonly eye = new RoadFollow(CHASE_EYE);
  private readonly look = new RoadFollow(CHASE_LOOK);
  /** Привязка к машине и дорога под ней. */
  private readonly hold = new CarHold();
  private readonly under = new RoadFollow(HOLD.ride);
  /** На сколько метров кадр впереди машины и что от этого ещё не доехало. */
  private readonly lead = new Spring(HOLD.rate);
  private ahead = 0;
  /** true — машина стоит на своём месте экрана. false — кадр едет по дороге сам, машина ходит по нему. */
  tied = true;
  /** Куда смотрит камера по земле. */
  private azimuth = -SIDE_ANGLE;
  private readonly focus = new THREE.Vector2();
  private readonly wanted = new THREE.Vector2();
  /** Высота точки, на которую смотрит кадр, метры. */
  private level = 0;
  private readonly target = new THREE.Vector3();
  private readonly step = new THREE.Vector3();
  /** Дистанция вида сзади: какую выбрал игрок и какая сейчас. */
  private wantedDistance = 1;
  private distance = 1;
  /** На сколько градусов кадр сейчас шире обычного. */
  private wide = 0;
  /** Где на экране кнопки. null — мешать нечему. */
  guard: Guard | null = null;
  /** Доля ширины экрана под панелью меню и сдвиг кадра от кнопок. */
  private panel = 0;
  private dodge = 0;
  /** Доля высоты экрана под панелью меню: она бывает и снизу. */
  private floor = 0;
  private standing = false;
  private readonly corner = new THREE.Vector3();

  constructor(mode: CameraMode = CAMERA_MODES[0]) {
    this.view = mode;
    this.setAspect(this.aspect);
  }

  get camera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    return this.horizon ? this.deep : this.flat;
  }

  /** Витрина в меню вместо вида заезда. */
  set staged(on: boolean) {
    this.standing = on;
    this.floor = 0;
    this.deep.fov = on ? STAND.fov : CHASE.fov + this.wide;
    this.setAspect(this.aspect);
  }

  get staged(): boolean {
    return this.standing;
  }

  /** Сколько экрана закрыто справа и снизу, доли: машина встаёт посередине остального. */
  framed(right: number, bottom: number): void {
    if (right === this.panel && bottom === this.floor) return;
    this.panel = right;
    this.floor = bottom;
    this.shift();
  }

  /** Поставить камеру перед машиной. */
  stand({ x, y, z, body }: CameraSubject): void {
    const { deep } = this;
    const heading = body?.heading ?? 0;
    const [s, c] = [Math.sin(heading), Math.cos(heading)];
    // На узком кадре отходим дальше: машина должна влезть целиком.
    const back = Math.max(1, 1.15 / (this.aspect * (1 - this.panel)));
    const [ahead, side] = [STAND.ahead * back, STAND.side * back];
    deep.position.set(x + s * ahead + c * side, z + STAND.height * back, -(y + c * ahead - s * side));
    deep.lookAt(this.target.set(x + s * 0.4, z + STAND.aim, -(y + c * 0.4)));
    deep.updateMatrixWorld();
  }

  /**
   * На сколько секунд вперёд от машины кран и склад становятся сквозными.
   * Под низким углом они закрывают дорогу дальше.
   */
  get clearSeconds(): number {
    return this.view === "iso" ? 0.9 : 0.45;
  }

  /** В кадре виден горизонт: нужны небо и дымка. */
  get horizon(): boolean {
    return this.standing || this.view === "chase";
  }

  get mode(): CameraMode {
    return this.view;
  }

  /** После смены вида вызвать snap: наезд и поворот между видами укачивали бы. */
  set mode(mode: CameraMode) {
    this.view = mode;
    this.setAspect(this.aspect);
  }

  /** Какую долю ширины экрана справа занимает панель: середина кадра уходит влево от неё. */
  set covered(share: number) {
    this.panel = share;
    this.shift();
  }

  /** Сдвинуть готовый кадр: направление взгляда и перспектива не меняются. */
  private shift(): void {
    // Камера с перспективой берёт пропорции кадра из этих чисел: ширина должна быть настоящей.
    const width = 1000 * this.aspect;
    const x = width * (this.panel / 2 + this.dodge);
    const y = 1000 * (this.floor / 2);
    for (const camera of [this.flat, this.deep]) {
      if (x !== 0 || y !== 0) camera.setViewOffset(width, 1000, x, y, width, 1000);
      else if (camera.view?.enabled) camera.clearViewOffset();
    }
  }

  /** На какую долю ширины кадр надо сдвинуть, чтобы кузов не зашёл под кнопки. Плюс — картинка влево. */
  private wantedDodge({ x, y, z, body }: CameraSubject): number {
    const { guard, camera, corner } = this;
    if (!guard || !body || this.panel > 0) return 0;
    const [s, c] = [Math.sin(body.heading), Math.cos(body.heading)];
    let [left, right, bottom] = [Infinity, -Infinity, -Infinity];
    for (const across of [-body.width / 2, body.width / 2]) {
      for (const along of [-body.length / 2, body.length / 2]) {
        for (const h of [0, BODY_HEIGHT]) {
          corner.set(x + c * across + s * along, z + h, s * across - y - c * along).project(camera);
          // Сдвиг, который уже действует, вычитаем: иначе он гонялся бы сам за собой.
          const u = (corner.x + 1) / 2 + this.dodge;
          left = Math.min(left, u);
          right = Math.max(right, u);
          bottom = Math.max(bottom, (1 - corner.y) / 2);
        }
      }
    }
    const low = (top: number) => Math.min(1, Math.max(0, (bottom - top + DODGE.above) / DODGE.above));
    const fromRight = Math.max(0, right - guard.right.edge + DODGE.margin) * low(guard.right.top);
    const fromLeft = Math.max(0, guard.left.edge + DODGE.margin - left) * low(guard.left.top);
    // Кузов шире просвета: ставим его посередине.
    return fromRight > 0 && fromLeft > 0 ? (fromRight - fromLeft) / 2 : fromRight - fromLeft;
  }

  private avoidPads(car: CameraSubject, share: number): void {
    const goal = this.wantedDodge(car);
    const was = this.dodge;
    this.dodge += (goal - was) * share;
    if (Math.abs(goal - this.dodge) < 1e-4) this.dodge = goal;
    if (this.dodge !== was) this.shift();
  }

  /** Выбранная дистанция вида сзади. Остальные виды её не замечают. */
  set reach(value: number) {
    this.wantedDistance = value;
  }

  /** Насколько кадр шире обычного, градусы. */
  get widening(): number {
    return this.wide;
  }

  /**
   * «Динамічна камера»: на полном ходу кадр чуть шире, с нитро или «Шаленством» ещё шире. Дистанция
   * при этом не меняется. speed — доля предела скорости, null — эффект выключен.
   */
  rush(speed: number | null, boosted: boolean, frameSeconds: number): void {
    const fast = speed === null ? 0 : Math.min(1, Math.max(0, (speed - RUSH.from) / (1 - RUSH.from)));
    const goal = speed === null ? 0 : boosted ? RUSH.boost : RUSH.speed * fast;
    this.wide += (goal - this.wide) * (1 - Math.exp(-frameSeconds / RUSH.seconds));
    if (Math.abs(goal - this.wide) < 0.005) this.wide = goal;
    const fov = CHASE.fov + this.wide;
    if (this.view !== "chase" || this.standing || this.deep.fov === fov) return;
    this.deep.fov = fov;
    this.deep.updateProjectionMatrix();
  }

  setAspect(aspect: number): void {
    this.aspect = aspect;
    this.deep.aspect = aspect;
    this.shift();
    if (this.view !== "chase") {
      const half = VIEWS[this.view].height / 2;
      this.flat.top = half;
      this.flat.bottom = -half;
      this.flat.left = -half * aspect;
      this.flat.right = half * aspect;
    }
    this.camera.updateProjectionMatrix();
  }

  /** Мгновенно встать на машину: старт, возврат на трассу, смена режима. */
  snap(car: CameraSubject): void {
    this.hold.snap(car);
    this.under.snap(car);
    this.lead.settle();
    this.ahead = leadOf(car);
    if (this.view === "turn") {
      this.azimuth = car.trackHeading - SIDE_ANGLE;
      this.aim(car);
      this.focus.copy(this.wanted);
      this.level = this.tied ? this.under.z : levelOf(car.track, car.path, car.s, CALM_RIDE.level);
      this.place();
    } else if (this.view === "chase") {
      this.wide = 0;
      this.distance = this.wantedDistance;
      this.stretchEye();
      this.eye.snap(car);
      this.look.snap(car);
      this.chase(car);
    } else {
      this.road.snap(car);
      this.ride(car.track);
    }
    this.avoidPads(car, 1);
  }

  update(car: CameraSubject, frameSeconds: number): void {
    this.hold.update(car, frameSeconds);
    this.under.update(car, frameSeconds);
    this.lead.value = this.ahead - leadOf(car);
    this.lead.relax(frameSeconds);
    this.ahead = leadOf(car) + this.lead.value;
    if (this.view === "turn") {
      const turn = wrapAngle(car.trackHeading - SIDE_ANGLE - this.azimuth);
      this.azimuth += turn * (1 - Math.exp(-TURN_RATE * frameSeconds));
      this.aim(car);
      if (this.tied) {
        this.focus.copy(this.wanted);
        this.level = this.under.z;
      } else {
        this.focus.lerp(this.wanted, 1 - Math.exp(-FOLLOW_RATE * frameSeconds));
        this.level += (levelOf(car.track, car.path, car.s, CALM_RIDE.level) - this.level) * (1 - Math.exp(-FOLLOW_RATE * frameSeconds));
      }
      this.place();
    } else if (this.view === "chase") {
      this.distance += (this.freeOf(car) - this.distance) * (1 - Math.exp(-frameSeconds / ZOOM_SECONDS));
      this.stretchEye();
      this.eye.update(car, frameSeconds);
      this.look.update(car, frameSeconds);
      this.chase(car);
    } else {
      this.road.update(car, frameSeconds);
      this.ride(car.track);
    }
    this.avoidPads(car, 1 - Math.exp(-DODGE.rate * frameSeconds));
  }

  /** Кадр держит машину и смотрит чуть вперёд по дороге. Без привязки он едет по дороге сам. */
  private ride(track: Track): void {
    const { focus, heading } = this.road;
    if (this.tied) {
      const { hold, under, ahead } = this;
      this.focus.set(hold.x + Math.sin(under.heading) * ahead, hold.y + Math.cos(under.heading) * ahead);
      this.level = under.z;
    } else {
      this.focus.set(focus.x, focus.y);
      this.level = this.road.z;
    }
    if (this.view === "iso") {
      const start = track.main.at(0);
      this.azimuth = Math.atan2(start.tx, start.ty) - ISO_ANGLE;
    } else {
      this.azimuth = (this.view === "slow" ? heading : 0) - SIDE_ANGLE;
    }
    this.place();
  }

  /** Участок дороги под камерой отодвигается вместе с дистанцией. */
  private stretchEye(): void {
    const back = CHASE.back * this.distance;
    this.eye.centre = [-back - CHASE.span, -back + CHASE.span];
  }

  /** Стена между камерой и машиной: подъехать ближе, пока машину снова не видно целиком. */
  private freeOf(car: CameraSubject): number {
    return freeDistance(this.wantedDistance, (k) => {
      const back = CHASE.back * k;
      const at = this.tied ? this.behind(car, back) : this.eye.point(car, [-back - CHASE.span, -back + CHASE.span]);
      return firstWall(car.track, car, { ...at, z: this.eye.z }) !== null;
    });
  }

  /** Куда идёт дорога под машиной: от участка позади неё к участку впереди. */
  private along(): { tx: number; ty: number } {
    const from = this.eye.focus;
    const to = this.look.focus;
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return { tx: (to.x - from.x) / length, ty: (to.y - from.y) / length };
  }

  /** Место камеры строго за машиной. В тесном повороте оно вышло бы за борт: тогда камера сдвигается к дороге. */
  private behind(car: CameraSubject, back: number): { x: number; y: number } {
    const { tx, ty } = this.along();
    const { hold } = this;
    const at = { x: hold.x - tx * back, y: hold.y - ty * back };
    const on = roadAt(car.track, car.path, car.s - back);
    const p = on.path.at(on.s);
    // Сдвигаемся поперёк взгляда, а просвет считаем поперёк дороги.
    const across = Math.max(0.4, tx * p.tx + ty * p.ty);
    const offset = (at.x - p.x) * p.ty - (at.y - p.y) * p.tx;
    const shift = (within(offset, p.halfWidth - HOLD.edge) - offset) / across;
    return { x: at.x + ty * shift, y: at.y - tx * shift };
  }

  /** Направление взгляда ведёт дорога, отсюда и плавный поворот. */
  private chase(car: CameraSubject): void {
    let { tx, ty } = this.along();
    if (this.tied) {
      const at = this.behind(car, CHASE.back * this.distance);
      this.focus.set(at.x, at.y);
    } else {
      const from = this.eye.focus;
      const side = this.eye.side * CHASE.side;
      this.focus.set(from.x + ty * side, from.y - tx * side);
    }
    const { deep, focus } = this;
    // Сим x/y → мир x/-z.
    const dx = car.x - focus.x;
    const dy = car.y - focus.y;
    const bearing = Math.atan2(dx * ty - dy * tx, dx * tx + dy * ty);
    const widest = Math.atan(CHASE_HOLD.side * Math.tan(THREE.MathUtils.degToRad(deep.fov / 2)) * this.aspect);
    const turn = Math.sign(bearing) * Math.max(0, Math.abs(bearing) - widest);
    [tx, ty] = [tx * Math.cos(turn) + ty * Math.sin(turn), ty * Math.cos(turn) - tx * Math.sin(turn)];
    const ahead = dx * tx + dy * ty;
    const usual = CHASE.focus + (CHASE.height - CHASE.focus) * this.distance;
    const height = Math.min(usual, Math.max(CHASE_HOLD.lowest, ahead * CHASE_HOLD.slope));
    deep.position.set(focus.x, this.eye.z + height, -focus.y);
    // На склоне взгляд мягко поднимается и опускается вместе с дорогой: видно, что за гребнем и куда приземляться.
    const climb = ((this.look.z - this.eye.z) / CLIMB_RUN) * CHASE.climb;
    this.target.copy(deep.position).add(this.step.set(tx, climb - CHASE_SLOPE, -ty));
    deep.lookAt(this.target);
    deep.updateMatrixWorld();
  }

  private aim(car: CameraSubject): void {
    // Метры по земле «вверх по экрану» длиннее на 1/sin(наклона).
    const { height, pitch } = VIEWS.turn;
    const up = (height * (this.tied ? HOLD.below : CAR_BELOW_CENTER)) / Math.sin(THREE.MathUtils.degToRad(pitch));
    if (this.tied) {
      this.wanted.set(this.hold.x + Math.sin(this.azimuth) * up, this.hold.y + Math.cos(this.azimuth) * up);
      return;
    }
    this.wanted.set(
      car.x + car.vx * LOOKAHEAD_SECONDS + Math.sin(this.azimuth) * up,
      car.y + car.vy * LOOKAHEAD_SECONDS + Math.cos(this.azimuth) * up,
    );
  }

  private place(): void {
    if (this.view === "chase") return;
    const pitch = THREE.MathUtils.degToRad(VIEWS[this.view].pitch);
    const back = Math.cos(pitch) * DISTANCE;
    // Сим x/y → мир x/-z.
    this.target.set(this.focus.x, this.level, -this.focus.y);
    this.flat.position.set(
      this.focus.x - Math.sin(this.azimuth) * back,
      this.level + Math.sin(pitch) * DISTANCE,
      -(this.focus.y - Math.cos(this.azimuth) * back),
    );
    this.flat.lookAt(this.target);
    this.flat.updateMatrixWorld();
  }
}
