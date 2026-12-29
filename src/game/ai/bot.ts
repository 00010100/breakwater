import type { BotSkill } from "../content/rivals";
import { approach, clamp, localVelocity } from "../sim/car";
import type { Racer } from "../sim/racer";
import { MAIN } from "../sim/track";
import type { Commands } from "../sim/types";
import { reachFor, steerTo } from "./driver";
import type { Random } from "./random";
import type { Route, RoutePosition } from "./route";

/** Решения 10 раз в секунду, управление каждый такт. */
const THINK_TICKS = 6;
/** Выбранную линию бот держит хотя бы столько, секунды. */
const HOLD_SECONDS = 0.5;
/** Расстояние между тремя боковыми линиями, метры. */
const LANE_WIDTH = 2.9;
const LANES = [0, -1, 1];
/** Меньше этого между серединами машин поперёк дороги — уже касание, метры. */
const SIDE_CLEARANCE = 2.4;
/** Машины ближе этого вдоль дороги едут бок о бок. */
const ALONGSIDE = 5.2;
/** Как далеко вперёд замечать соперников. */
const SIGHT = 32;
/** За сколько метров до развилки выбирать ветку. */
const FORK_FROM = 70;
/** Медленнее этого бот не тормозит, чтобы не встать, м/с. */
const CREEP = 5;

/** Соперник глазами бота. */
interface Seen {
  /** На сколько метров впереди. Минус — сзади. */
  gap: number;
  offset: number;
  speed: number;
}

/** Решение, которое сработает после задержки реакции. */
interface Decision {
  at: number;
  lane: number;
  follow: number;
}

/**
 * Соперник. Видит то же, что человек, и отдаёт те же команды: руль, тормоз.
 * Держит гоночную линию или одну из двух соседних, объезжает машины впереди
 * и не таранит их. Сложность задают запас в поворотах, реакция и ошибки.
 */
export class Bot {
  private readonly routes: readonly Route[];
  private readonly skill: BotSkill;
  private readonly random: Random;
  private route: Route;
  private lane = 0;
  /** Текущий сдвиг от гоночной линии, метры. Меняется плавно. */
  private shift = 0;
  /** Быстрее этого ехать нельзя: впереди машина. */
  private follow = Infinity;
  private readonly pending: Decision[] = [];
  private tick = 0;
  private laneSince = -Infinity;
  /** Для какого круга ветка уже выбрана. */
  private forkLap = -1;
  /** Ошибка: на время меняет запас в поворотах. */
  private slip = { pace: 1, until: 0 };
  /** Задержка на старте, такты. */
  private readonly launch: number;

  constructor(routes: readonly Route[], skill: BotSkill, random: Random) {
    this.routes = routes;
    this.skill = skill;
    this.random = random;
    this.route = routes[0];
    this.launch = Math.round((0.1 + random() * 0.25) * 60);
  }

  drive(self: Racer, all: readonly Racer[], out: Commands): void {
    out.steer = 0;
    out.brake = false;
    out.reset = false;
    this.tick += 1;
    if (this.tick <= this.launch) {
      out.brake = true;
      return;
    }

    const speed = Math.max(0, localVelocity(self.car).forward);
    const me = this.chooseBranch(self, this.locate(self), all);
    if (this.tick % THINK_TICKS === 0) this.think(self, me, speed, all);
    while (this.pending.length > 0 && this.pending[0].at <= this.tick) {
      const next = this.pending.shift()!;
      this.follow = next.follow;
      if (next.lane !== this.lane) {
        this.lane = next.lane;
        this.laneSince = this.tick;
      }
    }

    // Перестроение занимает время и на малой скорости идёт медленнее.
    const rate = clamp(speed * 0.22, 1, 5);
    this.shift = approach(this.shift, this.lane * LANE_WIDTH, rate / 60);

    const { def, car } = self;
    const goal = me.r + reachFor(def, speed);
    out.steer = steerTo(def, car, speed, this.route.point(goal, this.offsetAt(goal, this.shift)));
    out.brake = speed > CREEP && this.mustBrake(self, me.r, speed);
  }

  /** Место на своём маршруте. Если машину вытеснили на другую ветку, маршрут меняется. */
  private locate(self: Racer): RoutePosition {
    const { car, location } = self;
    const here = this.route.locate(location, car.x, car.y);
    // На развилке край своей дороги упирается в нос острова: лучше уйти к соседней.
    const pushedOut =
      here !== null &&
      location.path !== this.route.id &&
      Math.abs(here.offset) > this.route.limit(here.r);
    if (here && !pushedOut) return here;
    return this.takeRoute(this.routes.find((r) => r.id === location.path)!, self);
  }

  private takeRoute(route: Route, self: Racer): RoutePosition {
    const { car, location } = self;
    const here = route.locate(location, car.x, car.y)!;
    this.route = route;
    // Линии маршрутов разные: начинаем с того места, где машина сейчас, и сходимся плавно.
    this.shift = here.offset - route.ideal(here.r) * this.skill.line;
    return here;
  }

  private offsetAt(r: number, shift: number): number {
    const limit = this.route.limit(r);
    return clamp(this.route.ideal(r) * this.skill.line + shift, -limit, limit);
  }

  private see(others: readonly Racer[], self: Racer, me: RoutePosition): Seen[] {
    const seen: Seen[] = [];
    for (const o of others) {
      if (o === self || o.ghost) continue;
      const at = this.route.locate(o.location, o.car.x, o.car.y);
      if (!at) continue;
      const gap = this.route.ahead(me.r, at.r);
      if (gap < -10 || gap > SIGHT) continue;
      const p = this.route.center(at.r);
      seen.push({ gap, offset: at.offset, speed: o.car.vx * p.tx + o.car.vy * p.ty });
    }
    return seen;
  }

  private think(self: Racer, me: RoutePosition, speed: number, all: readonly Racer[]): void {
    const seen = self.ghost ? [] : this.see(all, self, me);
    const held = (this.tick - this.laneSince) / 60 < HOLD_SECONDS;
    const lane = held ? this.lane : this.chooseLane(me, speed, seen);
    this.pending.push({
      at: this.tick + Math.round(this.skill.reaction * 60),
      lane,
      follow: this.followSpeed(me, seen),
    });
    this.maybeSlip();
  }

  private chooseLane(me: RoutePosition, speed: number, seen: readonly Seen[]): number {
    let best = this.lane;
    let bestCost = Infinity;
    for (const lane of LANES) {
      let cost = Math.abs(lane) * 0.4 + (lane === this.lane ? 0 : 0.25);
      for (const o of seen) {
        const mine = this.offsetAt(me.r + o.gap, lane * LANE_WIDTH);
        const aside = Math.abs(mine - o.offset);
        if (Math.abs(o.gap) <= ALONGSIDE) {
          // Рядом машина: не перестраиваться через неё.
          const toward = (mine - me.offset) * (o.offset - me.offset) > 0;
          const reaches = Math.abs(mine - me.offset) > Math.abs(o.offset - me.offset) - SIDE_CLEARANCE;
          if (aside < SIDE_CLEARANCE || (toward && reaches)) cost += 4;
        } else if (o.gap > 0 && aside < SIDE_CLEARANCE) {
          // Впереди машина на этой линии: чем скорее догоним, тем хуже.
          const seconds = (o.gap - ALONGSIDE) / Math.max(0.5, speed - o.speed);
          if (o.gap < 14 || seconds < 2.5) cost += 1 + 1.5 * (1 - o.gap / SIGHT);
        } else if (o.gap < 0 && aside < SIDE_CLEARANCE && lane !== this.lane && o.speed > speed) {
          // Сзади догоняют: не бросаться под нос.
          cost += 1;
        }
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = lane;
      }
    }
    return best;
  }

  /** Предел скорости, чтобы не въехать в машину на своей траектории. */
  private followSpeed(me: RoutePosition, seen: readonly Seen[]): number {
    let limit = Infinity;
    for (const o of seen) {
      if (o.gap < 3) continue;
      const mine = this.offsetAt(me.r + o.gap, this.shift);
      // Близко важно, где машина сейчас, дальше — куда она успеет сместиться.
      const near = clamp(1 - (o.gap - 5) / 8, 0, 1);
      const aside = Math.abs(mine + (me.offset - mine) * near - o.offset);
      if (aside > 2) continue;
      limit = Math.min(limit, Math.max(0, o.speed) + Math.max(0, o.gap - 5) * 1.3 + 0.5);
    }
    return limit;
  }

  private mustBrake(self: Racer, r: number, speed: number): boolean {
    if (speed > this.follow + 1) return true;
    const { def } = self;
    const pace = this.skill.pace * (this.tick < this.slip.until ? this.slip.pace : 1);
    const stopping = (speed * speed) / (2 * def.brakeDecel) + 6;
    for (let d = 0; d <= stopping; d += 2) {
      const bend = Math.abs(this.route.curvature(r + d, this.skill.line, this.shift));
      const limit2 = (pace * def.grip) / Math.max(1e-4, bend);
      if (speed * speed > limit2 + 2 * def.brakeDecel * 0.8 * d) return true;
    }
    return false;
  }

  /** Перед развилкой выбрать ветку на этот круг. */
  private chooseBranch(self: Racer, me: RoutePosition, all: readonly Racer[]): RoutePosition {
    const { location, race } = self;
    if (location.path !== MAIN || this.forkLap === race.lap) return me;
    const fork = this.routes.find((r) => {
      const to = r.forkAt - location.s;
      return to > 0 && to < FORK_FROM;
    });
    if (!fork) return me;
    this.forkLap = race.lap;
    // Короткая быстрее, но узкая: если впереди близко едут, длинная заманчивее.
    const busy = this.see(all, self, me).some((o) => o.gap > 4 && o.gap < 22);
    const chance = this.skill.longWay + (busy ? 0.3 : 0);
    const route = this.random() < chance ? fork : this.routes[0];
    return route === this.route ? me : this.takeRoute(route, self);
  }

  /** Ошибки: поздно затормозил или зря сбросил скорость. */
  private maybeSlip(): void {
    if (this.tick < this.slip.until) return;
    // mistakes — сколько раз за 30 секунд в среднем.
    if (this.random() >= (this.skill.mistakes * THINK_TICKS) / (30 * 60)) return;
    this.slip = {
      pace: this.random() < 0.5 ? 1.35 : 0.65,
      until: this.tick + Math.round((1 + this.random()) * 60),
    };
  }
}
