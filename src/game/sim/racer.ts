import { atan2, cos, hypot, sin } from "./math";
import RAPIER from "@dimforge/rapier2d-compat";
import { type CarDef, WALL } from "../content/cars";
import { ITEMS } from "../content/items";
import type { GridSlot } from "../content/types";
import { COMBAT, type Loadout, type OilDef, ROCKET, TRAPS } from "../content/weapons";
import type { Aim } from "./arsenal";
import { clamp, type Condition, DEAD_END_SPEED, drive, localVelocity } from "./car";
import { Fighter } from "./fighter";
import { RaceRules } from "./race";
import type { Vec2 } from "./spline";
import type { StateIO } from "./state";
import { locate, MAIN, offPavement, pathOf, type Track, type TrackLocation } from "./track";
import { type CarState, type Commands, createCommands, type Denial, type HitResult, type RaceState, type SimEvent } from "./types";

/** Сколько секунд машина может стоять с нажатым газом до возврата на трассу. */
const STUCK_SECONDS = 2;
/** Если за это время машина сдвинулась меньше, она застряла. */
const STUCK_DISTANCE = 1.5;
/** Столько секунд задом наперёд, и машина едет не туда. */
const WRONG_WAY_SECONDS = 0.7;
/** Касания чаще этого интервала считаются одним. */
const TOUCH_GAP_SECONDS = 0.5;
/** После возврата машина хотя бы столько секунд проходит сквозь соперников. */
const GHOST_SECONDS = 1.5;
/** И не становится твёрдой, пока кто-то ближе этого расстояния, метры. */
const GHOST_CLEARANCE = 5;
/** Возврат отступает от ловушек не дальше этого назад и вбок, метры. */
const RETURN_BACK = 60;
const RETURN_ASIDE = 2.6;
/** Дальше этого от последней безопасной точки машина уже сошла с трассы, метры. */
const ASTRAY = 12;

// Группы столкновений Rapier: старшие 16 бит — кто я, младшие — с кем сталкиваюсь.
const BORDER = 0x0001;
const CAR = 0x0002;
const GHOST = 0x0004;
export const WALL_GROUPS = (BORDER << 16) | BORDER | CAR | GHOST;
const CAR_GROUPS = (CAR << 16) | BORDER | CAR;
const GHOST_GROUPS = (GHOST << 16) | BORDER;
/** Финишировала: ни с чем не сталкивается. */
const NO_GROUPS = 0;
/** Столько секунд после финиша полупрозрачная машина ещё катится, потом её нет. */
export const FADE_SECONDS = 1;
/** Руки сняты с руля. */
const COASTING = createCommands();

/** Участник заезда: чем управляет и откуда стартует. */
export interface RacerEntry {
  id: string;
  def: CarDef;
  grid: GridSlot;
  /** Модули. Если не указаны, ракета и масло. */
  loadout?: Loadout;
}

/** Одна машина в заезде: кузов в физике, круги, броня и заряды, возврат на трассу. */
export class Racer {
  readonly id: string;
  readonly def: CarDef;
  car: CarState;
  /** Где машина на трассе. */
  location: TrackLocation;
  /** Метры от линии старта с учётом кругов. По ним считаются места. */
  distance: number;
  /** События последнего такта. */
  events: SimEvent[] = [];
  /** Насколько машина на грунте: 0 — вся на дороге, 1 — всеми колёсами на обочине. */
  dirt = 0;
  /** Машина едет против движения. */
  wrongWay = false;
  /** После возврата машина прозрачна для соперников. */
  ghost = false;
  /** Номер кузова в физике: по нему находится пара в событиях столкновений. */
  readonly collider: number;
  readonly fighter: Fighter;
  /** Кто на прицеле у ракеты. */
  aim: Aim | null = null;
  /** Кого захватит перехватчик из третьего слота. */
  mark: Racer | null = null;
  /** Где машина была в начале такта, и какой путь уже прошла. */
  readonly from = { x: 0, y: 0 };
  before = 0;
  /** Колёса сейчас в чужом масле. Снова скорость оно снимет, только когда машина выедет и вернётся. */
  wet = false;
  /** Можно ли поставить сюда машину после возврата: решает Simulation, она знает про ловушки. */
  free: (at: Vec2) => boolean = () => true;

  private readonly track: Track;
  private readonly rules: RaceRules;
  private readonly body: RAPIER.RigidBody;
  private readonly shape: RAPIER.Collider;
  private readonly inertia: number;
  private readonly touching = new Set<number>();
  private steady: { vx: number; vy: number; spin: number } | null = null;
  private sinceTouch = Infinity;
  private sinceBump = Infinity;
  private touchStarted = false;
  private bumpStarted = false;
  private ghostTime = 0;
  private stuckTime = 0;
  private stuckAt = { x: 0, y: 0 };
  private wrongWayTime = 0;
  private safe: { path: string; s: number };

  constructor(world: RAPIER.World, track: Track, entry: RacerEntry, laps: number) {
    this.track = track;
    this.id = entry.id;
    this.def = entry.def;
    this.fighter = new Fighter(entry.loadout ?? { front: ROCKET, rear: TRAPS.oil }, entry.def.armour);

    const { mass, length, width } = this.def;
    this.inertia = (mass * (length * length + width * width)) / 12;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(mass, { x: 0, y: 0 }, this.inertia)
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    const round = 0.3;
    this.shape = world.createCollider(
      RAPIER.ColliderDesc.roundCuboid(width / 2 - round, length / 2 - round, round)
        .setDensity(0)
        .setFriction(0.05)
        .setRestitution(0)
        .setCollisionGroups(CAR_GROUPS)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      this.body,
    );
    this.collider = this.shape.handle;

    const { at, offset } = entry.grid;
    this.rules = new RaceRules(track, laps);
    this.safe = { path: MAIN, s: track.main.wrap(at) };
    this.car = this.place(track.main.wrap(at), MAIN, offset);
    this.location = locate(track, this.car.x, this.car.y);
    this.distance = this.rules.distance(this.location.progress);
  }

  get race(): RaceState {
    return this.rules.state;
  }

  /** Машина в гонке и не прозрачна: в неё можно попасть, её можно толкнуть, она наезжает на ловушки. */
  get solid(): boolean {
    return !this.ghost && this.race.finish === null;
  }

  /** Финишировала и уже растаяла: её нет ни на трассе, ни на карте. */
  get gone(): boolean {
    const { finish, time } = this.race;
    return finish !== null && time - finish >= FADE_SECONDS;
  }

  /** Оружие уже разрешено. */
  get canFight(): boolean {
    return this.solid && this.race.time >= COMBAT.lockSeconds;
  }

  /** Почему предмет сейчас не сработает. null — сработает. */
  itemDenial(): Denial | null {
    return this.canFight ? this.fighter.itemDenial() : "locked";
  }

  /** Поставить машину на трассу носом по ходу движения. */
  private place(s: number, pathId: string, offset = 0): CarState {
    const path = pathOf(this.track, pathId);
    const p = path.at(s);
    const { x, y } = path.offsetPoint(s, offset);
    const heading = atan2(p.tx, p.ty);
    this.body.setTranslation({ x, y }, true);
    this.body.setRotation(-heading, true);
    this.body.setLinvel({ x: 0, y: 0 }, true);
    this.body.setAngvel(0, true);
    this.touching.clear();
    this.stuckTime = 0;
    this.stuckAt = { x, y };
    this.wrongWayTime = 0;
    this.wrongWay = false;
    this.dirt = 0;
    return { x, y, heading, vx: 0, vy: 0, yawRate: 0, steer: 0, throttle: 1, touchingWall: false, scrape: 0 };
  }

  /** Вернуть машину на последнюю безопасную точку. Пройденные ворота не меняются. */
  private returnToTrack(): void {
    const { path, s, offset } = this.clearPoint();
    this.car = this.place(s, path, offset);
    this.location = locate(this.track, this.car.x, this.car.y);
    this.rules.returned(this.events);
    // Точка возврата может быть занята, а машина стоит на пути у остальных.
    this.setGhost(true);
    this.ghostTime = GHOST_SECONDS;
  }

  /** Точка возврата, а если на ней чужая ловушка, то ближайшая свободная рядом или позади. Вперёд не переносит. */
  private clearPoint(): { path: string; s: number; offset: number } {
    const { path: id, s: from } = this.safe;
    const path = pathOf(this.track, id);
    for (let back = 0; back <= RETURN_BACK; back += 2) {
      const s = path.closed ? path.wrap(from - back) : from - back;
      if (s < 0) break;
      const room = path.at(s).paved - this.def.width;
      for (const offset of [0, -RETURN_ASIDE, RETURN_ASIDE]) {
        if (Math.abs(offset) <= room && this.free(path.offsetPoint(s, offset))) return { path: id, s, offset };
      }
    }
    return { path: id, s: from, offset: 0 };
  }

  /** Куда машину вернут, если она сейчас не там. null — едет как обычно, возврат ей не нужен. */
  get returnPoint(): Vec2 | null {
    const at = pathOf(this.track, this.safe.path).offsetPoint(this.safe.s, 0);
    return this.race.finish === null && (this.ghost || hypot(at.x - this.car.x, at.y - this.car.y) > ASTRAY) ? at : null;
  }

  private setGhost(on: boolean): void {
    if (on === this.ghost) return;
    this.ghost = on;
    this.regroup();
  }

  /** С чем машина сейчас сталкивается. */
  private regroup(): void {
    this.shape.setCollisionGroups(this.race.finish !== null ? NO_GROUPS : this.ghost ? GHOST_GROUPS : CAR_GROUPS);
  }

  /** Толчок сбоку, м/с. Плюс — вправо. Для отладки и тестов бокового удара. */
  shove(speed: number): void {
    const fx = sin(this.car.heading);
    const fy = cos(this.car.heading);
    const j = this.def.mass * speed;
    this.body.applyImpulse({ x: fy * j, y: -fx * j }, true);
    this.readBody();
  }

  /**
   * Толчок от точки from со скоростью speed, м/с. Приложен к середине кузова,
   * поэтому не разворачивает. Вперёд не подгоняет: переднюю машину сдвигает вбок.
   */
  push(from: Vec2, speed: number): HitResult {
    const guard = this.fighter.guard();
    if (guard) return guard;
    const { car, def } = this;
    const [fx, fy] = [sin(car.heading), cos(car.heading)];
    const [dx, dy] = [car.x - from.x, car.y - from.y];
    const along = Math.min(0, dx * fx + dy * fy);
    // Ровно впереди: сторону всё равно надо выбрать.
    const aside = dx * fy - dy * fx || 0.01;
    const j = (def.mass * speed) / hypot(along, aside);
    this.body.applyImpulse({ x: (fx * along + fy * aside) * j, y: (fy * along - fx * aside) * j }, true);
    this.readBody();
    return "hit";
  }

  /** Включить «Шаленство» с хода: короткий рывок, но не дальше нового предела. */
  spur(): void {
    const { kick, top } = ITEMS.frenzy;
    const { forward } = localVelocity(this.car);
    const j = this.def.mass * clamp(this.def.maxSpeed * top - forward, 0, kick);
    this.body.applyImpulse({ x: sin(this.car.heading) * j, y: cos(this.car.heading) * j }, true);
    this.readBody();
  }

  /** Перед шагом физики: запомнить ход машины в «Шаленстві», чтобы чужой толчок его не сбил. */
  brace(): void {
    this.steady = null;
    if (this.fighter.frenzy === 0) return;
    const v = this.body.linvel();
    this.steady = { vx: v.x, vy: v.y, spin: this.body.angvel() };
  }

  /**
   * После шага: чужие кузова машину в «Шаленстві» не сдвигают вбок, не
   * подталкивают и не разворачивают. Сама она бьёт их с обычной силой, поэтому
   * потерю хода от своего удара не возвращаем. У борта всё решает физика.
   */
  resist(): void {
    if (!this.steady || !this.solid || this.touching.size > 0) return;
    const { heading } = this.car;
    const [fx, fy] = [sin(heading), cos(heading)];
    const split = (x: number, y: number) => [x * fx + y * fy, x * fy - y * fx];
    const v = this.body.linvel();
    const [f0, l0] = split(this.steady.vx, this.steady.vy);
    const [f1, l1] = split(v.x, v.y);
    if (Math.abs(f1 - f0) + Math.abs(l1 - l0) < 1e-4) return;
    const f = clamp(f1, Math.min(0, f0), Math.max(0, f0));
    const l = clamp(l1, Math.min(0, l0), Math.max(0, l0));
    this.body.setLinvel({ x: fx * f + fy * l, y: fy * f - fx * l }, true);
    this.body.setAngvel(this.steady.spin, true);
  }

  /** Попадание: броня, потеря скорости, пробой. */
  takeHit(damage: number): HitResult {
    const { vx, vy } = this.car;
    const { result, keep } = this.fighter.hit(damage);
    if (keep < 1) {
      const j = this.def.mass * (keep - 1);
      this.body.applyImpulse({ x: vx * j, y: vy * j }, true);
      this.readBody();
    }
    return result;
  }

  /** Колёса попали в масло. slowed — какую долю хода машина потеряла. null — масло не подействовало. */
  slip(oil: OilDef): { result: HitResult; slowed: number } | null {
    const result = this.fighter.slip(oil);
    if (result !== "hit") return result && { result, slowed: 0 };
    const { forward } = localVelocity(this.car);
    if (Math.abs(forward) < oil.slow) return { result, slowed: 0 };
    // Боковая скорость остаётся: в повороте машину уносит наружу, но не разворачивает.
    const j = -this.def.mass * forward * oil.loss;
    this.body.applyImpulse({ x: sin(this.car.heading) * j, y: cos(this.car.heading) * j }, true);
    this.readBody();
    return { result, slowed: oil.loss };
  }

  /** Начало такта: возврат по команде, тяга, тормоз и сцепление. */
  applyCommands(cmd: Commands, dt: number): void {
    if (this.race.finish !== null) {
      // Время и место записаны, машина докатывается сама и никому не мешает.
      if (this.gone) this.body.setLinvel({ x: 0, y: 0 }, true);
      cmd = COASTING;
    }
    if (cmd.reset) this.returnToTrack();
    this.from.x = this.car.x;
    this.from.y = this.car.y;
    this.before = this.distance;

    const forces = drive(this.def, this.car, cmd, dt, this.condition);
    const { mass } = this.def;
    this.body.applyImpulse({ x: forces.dvx * mass, y: forces.dvy * mass }, true);
    this.body.applyTorqueImpulse(-forces.dYaw * this.inertia, true);
    this.car.steer = forces.steer;
    this.car.throttle = forces.throttle;
  }

  /** Бой, грунт под колёсами и борт вместе. */
  private get condition(): Condition {
    const { fighter, car } = this;
    const { dirt } = this.def;
    // Сколько бы стен машина ни касалась, трение одно. Оторвалась — тяга сразу полная.
    const scrapes = car.touchingWall && car.scrape > WALL.freeSeconds && hypot(car.vx, car.vy) > DEAD_END_SPEED;
    return {
      grip: fighter.tyreGrip * (1 - (1 - dirt.grip) * this.dirt),
      speed: 1 - (1 - dirt.speed) * this.dirt,
      air: fighter.air,
      thrust: fighter.thrust * (scrapes ? WALL.thrust : 1),
      scrape: scrapes ? WALL.friction : 0,
    };
  }

  /** Касание стены началось или закончилось. */
  onWall(wall: number, on: boolean): void {
    if (on) {
      this.touching.add(wall);
      this.touchStarted = true;
    } else {
      this.touching.delete(wall);
    }
  }

  /** Столкновение с другой машиной. */
  onCar(): void {
    this.bumpStarted = true;
  }

  /** Конец такта: ворота и правила, потом заряды и таймеры боя. */
  finishStep(cmd: Commands, dt: number, others: readonly Racer[]): void {
    if (this.race.finish !== null) return this.rules.wait(dt);
    this.updateContacts(dt);
    this.findRoad();
    this.rules.update(this.from, this.car, this.location, dt, this.events);
    if (this.race.finish !== null) this.leave();
    this.updateWrongWay(dt);
    this.updateSafePoint();
    this.updateStuck(cmd, dt);
    this.updateGhost(dt, others);
    this.distance = this.rules.distance(this.location.progress);
    this.fighter.settle(dt, this.events);
  }

  /** Финиш: с этого такта машина не участвует ни в столкновениях, ни в бою. */
  private leave(): void {
    this.setGhost(false);
    this.regroup();
    this.car.touchingWall = false;
    this.car.scrape = 0;
    this.wrongWay = false;
  }

  /** Где машина на трассе и что у неё под колёсами. */
  private findRoad(): void {
    const { x, y } = this.car;
    this.location = locate(this.track, x, y);
    this.dirt = clamp(offPavement(this.track, this.location, x, y) / this.def.width + 0.5, 0, 1);
  }

  /** Состояние машины: записать в снимок или восстановить из него. Касания стен физика находит сама. */
  sync(io: StateIO): void {
    const { car, body, track } = this;
    car.x = io.num(car.x);
    car.y = io.num(car.y);
    car.heading = io.num(car.heading);
    car.vx = io.num(car.vx);
    car.vy = io.num(car.vy);
    car.yawRate = io.num(car.yawRate);
    car.steer = io.num(car.steer);
    car.throttle = io.num(car.throttle);
    car.touchingWall = io.flag(car.touchingWall);
    car.scrape = io.num(car.scrape);
    this.rules.sync(io);
    this.fighter.sync(io);
    const ghost = io.flag(this.ghost);
    this.wet = io.flag(this.wet);
    this.ghostTime = io.num(this.ghostTime);
    this.stuckTime = io.num(this.stuckTime);
    this.stuckAt = { x: io.num(this.stuckAt.x), y: io.num(this.stuckAt.y) };
    this.wrongWayTime = io.num(this.wrongWayTime);
    this.sinceTouch = io.num(this.sinceTouch);
    this.sinceBump = io.num(this.sinceBump);
    const paths = [track.main, ...track.branches.map((b) => b.path)];
    const ids = [MAIN, ...track.branches.map((b) => b.id)];
    const path = io.int(ids.indexOf(this.safe.path));
    this.safe = { path: ids[path], s: io.num(this.safe.s) };
    if (!io.reading) return;

    if (!paths[path]) throw new RangeError("В снимке другая трасса");
    this.ghost = ghost;
    this.regroup();
    body.setTranslation({ x: car.x, y: car.y }, true);
    body.setRotation(-car.heading, true);
    body.setLinvel({ x: car.vx, y: car.vy }, true);
    body.setAngvel(-car.yawRate, true);
    this.wrongWay = this.wrongWayTime > WRONG_WAY_SECONDS;
    this.events = [];
    this.findRoad();
    this.distance = this.rules.distance(this.location.progress);
  }

  /** Забрать положение и скорость из физики. */
  readBody(): void {
    const p = this.body.translation();
    const v = this.body.linvel();
    this.car.x = p.x;
    this.car.y = p.y;
    this.car.heading = -this.body.rotation();
    this.car.vx = v.x;
    this.car.vy = v.y;
    this.car.yawRate = -this.body.angvel();
  }

  private updateContacts(dt: number): void {
    const { car } = this;
    car.touchingWall = this.touching.size > 0;
    if (this.touchStarted && this.sinceTouch >= TOUCH_GAP_SECONDS) this.rules.touch(this.events);
    this.sinceTouch = car.touchingWall ? 0 : this.sinceTouch + dt;
    if (car.touchingWall) car.scrape += dt;
    // Стык секций борта серию не прерывает.
    else if (this.sinceTouch > WALL.gapSeconds) car.scrape = 0;
    this.touchStarted = false;

    this.sinceBump += dt;
    if (this.bumpStarted) {
      if (this.sinceBump >= TOUCH_GAP_SECONDS) this.events.push({ type: "bump" });
      this.sinceBump = 0;
    }
    this.bumpStarted = false;
  }

  private updateWrongWay(dt: number): void {
    const p = pathOf(this.track, this.location.path).at(this.location.s);
    const along = this.car.vx * p.tx + this.car.vy * p.ty;
    this.wrongWayTime = along < -2 ? this.wrongWayTime + dt : 0;
    this.wrongWay = this.wrongWayTime > WRONG_WAY_SECONDS;
  }

  /** Запомнить точку, где машина уверенно едет по трассе. */
  private updateSafePoint(): void {
    const { track, car, location } = this;
    if (car.touchingWall) return;
    const path = pathOf(track, location.path);
    const p = path.at(location.s);
    if (Math.abs(location.offset) > p.halfWidth - 1.5) return;
    if (localVelocity(car).forward < 5) return;
    if (car.vx * p.tx + car.vy * p.ty < 0.8 * hypot(car.vx, car.vy)) return;
    if (!this.rules.allows(location.progress)) return;
    this.safe = { path: location.path, s: location.s };
  }

  private updateStuck(cmd: Commands, dt: number): void {
    const { x, y } = this.car;
    if (hypot(x - this.stuckAt.x, y - this.stuckAt.y) > STUCK_DISTANCE) {
      this.stuckAt = { x, y };
      this.stuckTime = 0;
    } else if (!cmd.brake) {
      this.stuckTime += dt;
    }
    const p = pathOf(this.track, this.location.path).at(this.location.s);
    const outside = Math.abs(this.location.offset) > p.halfWidth + 3;
    if (outside || this.stuckTime >= STUCK_SECONDS) this.returnToTrack();
  }

  private updateGhost(dt: number, others: readonly Racer[]): void {
    if (!this.ghost) return;
    this.ghostTime -= dt;
    if (this.ghostTime > 0) return;
    const { x, y } = this.car;
    const near = others.some(
      (o) => o !== this && o.race.finish === null && hypot(o.car.x - x, o.car.y - y) < GHOST_CLEARANCE,
    );
    if (!near) this.setGhost(false);
  }
}
