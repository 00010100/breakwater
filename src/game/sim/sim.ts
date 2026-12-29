import RAPIER from "@dimforge/rapier2d-compat";
import type { CarDef } from "../content/cars";
import { drive, localVelocity } from "./car";
import { RaceRules } from "./race";
import { locate, MAIN, pathOf, type Track, type TrackLocation } from "./track";
import type { CarState, Commands, RaceState, SimEvent } from "./types";

/** Фиксированный шаг симуляции. */
export const SIM_DT = 1 / 60;

/** Сколько секунд машина может стоять с нажатым газом до возврата на трассу. */
const STUCK_SECONDS = 2;
/** Если за это время машина сдвинулась меньше, она застряла. */
const STUCK_DISTANCE = 1.5;
/** Касания чаще этого интервала считаются одним. */
const TOUCH_GAP_SECONDS = 0.5;

let ready: Promise<void> | null = null;
/** Загрузить WASM физики. Вызвать один раз до создания симуляции. */
export const loadPhysics = (): Promise<void> => (ready ??= RAPIER.init());

/** Заезд одной машины по трассе: физика, круги, возврат. */
export class Simulation {
  readonly track: Track;
  readonly carDef: CarDef;
  tick = 0;
  car: CarState;
  /** Где машина на трассе. */
  location: TrackLocation;
  /** События последнего такта. */
  events: SimEvent[] = [];
  /** Машина едет против движения. */
  wrongWay = false;

  private readonly rules: RaceRules;
  private readonly world: RAPIER.World;
  private readonly queue: RAPIER.EventQueue;
  private readonly body: RAPIER.RigidBody;
  private readonly bodyCollider: number;
  private readonly inertia: number;
  private readonly touching = new Set<number>();
  private sinceTouch = Infinity;
  private stuckTime = 0;
  private stuckAt = { x: 0, y: 0 };
  private wrongWayTime = 0;
  private safe: { path: string; s: number };

  constructor(track: Track, carDef: CarDef) {
    this.track = track;
    this.carDef = carDef;

    // Вид сверху: силы тяжести в плоскости нет.
    this.world = new RAPIER.World({ x: 0, y: 0 });
    this.world.timestep = SIM_DT;
    this.queue = new RAPIER.EventQueue(true);

    for (const wall of track.walls) {
      const pts = wall.closed ? [...wall.points, wall.points[0]] : wall.points;
      const vertices = new Float32Array(pts.flatMap((p) => [p.x, p.y]));
      // Стена односторонняя, дорога справа по ходу точек.
      const desc = RAPIER.ColliderDesc.polyline(vertices, null, RAPIER.PolylineFlags.ORIENTED)
        .setFriction(0.05)
        .setRestitution(0);
      this.world.createCollider(desc);
    }

    const { mass, length, width } = carDef;
    this.inertia = (mass * (length * length + width * width)) / 12;
    this.body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setAdditionalMassProperties(mass, { x: 0, y: 0 }, this.inertia)
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    const round = 0.3;
    this.bodyCollider = this.world.createCollider(
      RAPIER.ColliderDesc.roundCuboid(width / 2 - round, length / 2 - round, round)
        .setDensity(0)
        .setFriction(0.05)
        .setRestitution(0)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      this.body,
    ).handle;

    const { at, offset } = track.def.start;
    this.rules = new RaceRules(track);
    this.safe = { path: MAIN, s: track.main.wrap(at) };
    this.car = this.place(track.main.wrap(at), MAIN, offset);
    this.location = locate(track, this.car.x, this.car.y);
  }

  get race(): RaceState {
    return this.rules.state;
  }

  get time(): number {
    return this.tick * SIM_DT;
  }

  /** Поставить машину на трассу носом по ходу движения. */
  private place(s: number, pathId: string, offset = 0): CarState {
    const path = pathOf(this.track, pathId);
    const p = path.at(s);
    const { x, y } = path.offsetPoint(s, offset);
    const heading = Math.atan2(p.tx, p.ty);
    this.body.setTranslation({ x, y }, true);
    this.body.setRotation(-heading, true);
    this.body.setLinvel({ x: 0, y: 0 }, true);
    this.body.setAngvel(0, true);
    this.touching.clear();
    this.stuckTime = 0;
    this.stuckAt = { x, y };
    this.wrongWayTime = 0;
    this.wrongWay = false;
    return { x, y, heading, vx: 0, vy: 0, yawRate: 0, steer: 0, touchingWall: false };
  }

  /** Вернуть машину на последнюю безопасную точку. Пройденные ворота не меняются. */
  private returnToTrack(): void {
    this.car = this.place(this.safe.s, this.safe.path);
    this.location = locate(this.track, this.car.x, this.car.y);
    this.rules.returned(this.events);
  }

  /** Толчок сбоку, м/с. Плюс — вправо. Для отладки и тестов бокового удара. */
  shove(speed: number): void {
    const fx = Math.sin(this.car.heading);
    const fy = Math.cos(this.car.heading);
    const j = this.carDef.mass * speed;
    this.body.applyImpulse({ x: fy * j, y: -fx * j }, true);
    this.readBody();
  }

  /** Один такт: команды → тяга, тормоз и сцепление → физика → ворота и правила. */
  step(cmd: Commands): void {
    this.events = [];
    if (cmd.reset) this.returnToTrack();
    const from = { x: this.car.x, y: this.car.y };

    const forces = drive(this.carDef, this.car, cmd, SIM_DT);
    const { mass } = this.carDef;
    this.body.applyImpulse({ x: forces.dvx * mass, y: forces.dvy * mass }, true);
    this.body.applyTorqueImpulse(-forces.dYaw * this.inertia, true);
    this.car.steer = forces.steer;

    this.world.step(this.queue);
    this.readBody();
    this.readContacts();

    this.tick += 1;
    this.location = locate(this.track, this.car.x, this.car.y);
    this.rules.update(from, this.car, this.location, SIM_DT, this.events);
    this.updateWrongWay();
    this.updateSafePoint();
    this.updateStuck(cmd);
  }

  private readBody(): void {
    const p = this.body.translation();
    const v = this.body.linvel();
    this.car.x = p.x;
    this.car.y = p.y;
    this.car.heading = -this.body.rotation();
    this.car.vx = v.x;
    this.car.vy = v.y;
    this.car.yawRate = -this.body.angvel();
  }

  private readContacts(): void {
    let started = false;
    this.queue.drainCollisionEvents((a, b, on) => {
      const wall = a === this.bodyCollider ? b : a;
      if (on) {
        this.touching.add(wall);
        started = true;
      } else {
        this.touching.delete(wall);
      }
    });
    this.car.touchingWall = this.touching.size > 0;
    if (started && this.sinceTouch >= TOUCH_GAP_SECONDS) this.rules.touch(this.events);
    this.sinceTouch = this.car.touchingWall ? 0 : this.sinceTouch + SIM_DT;
  }

  private updateWrongWay(): void {
    const p = pathOf(this.track, this.location.path).at(this.location.s);
    const along = this.car.vx * p.tx + this.car.vy * p.ty;
    this.wrongWayTime = along < -2 ? this.wrongWayTime + SIM_DT : 0;
    this.wrongWay = this.wrongWayTime > 0.7;
  }

  /** Запомнить точку, где машина уверенно едет по трассе. */
  private updateSafePoint(): void {
    const { track, car, location } = this;
    if (car.touchingWall) return;
    const path = pathOf(track, location.path);
    const p = path.at(location.s);
    if (Math.abs(location.offset) > p.halfWidth - 1.5) return;
    if (localVelocity(car).forward < 5) return;
    if (car.vx * p.tx + car.vy * p.ty < 0.8 * Math.hypot(car.vx, car.vy)) return;
    if (!this.rules.allows(location.progress)) return;
    this.safe = { path: location.path, s: location.s };
  }

  private updateStuck(cmd: Commands): void {
    const { x, y } = this.car;
    if (Math.hypot(x - this.stuckAt.x, y - this.stuckAt.y) > STUCK_DISTANCE) {
      this.stuckAt = { x, y };
      this.stuckTime = 0;
    } else if (!cmd.brake) {
      this.stuckTime += SIM_DT;
    }
    const p = pathOf(this.track, this.location.path).at(this.location.s);
    const outside = Math.abs(this.location.offset) > p.halfWidth + 3;
    if (outside || this.stuckTime >= STUCK_SECONDS) this.returnToTrack();
  }

  dispose(): void {
    this.queue.free();
    this.world.free();
  }
}

export const cloneCar = (car: CarState): CarState => ({ ...car });
