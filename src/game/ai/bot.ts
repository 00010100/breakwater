import { DRIFT } from "../content/drift";
import type { ItemId } from "../content/items";
import type { BotFight, BotSkill } from "../content/rivals";
import { approach, clamp, localVelocity } from "../sim/car";
import { hypot } from "../sim/math";
import { type Crate, openAhead } from "../sim/crates";
import type { Racer } from "../sim/racer";
import type { Threat } from "../sim/threats";
import type { Simulation } from "../sim/sim";
import { MAIN } from "../sim/track";
import type { Trap } from "../sim/traps";
import { type Commands, createCommands } from "../sim/types";
import { Drifter } from "./drifter";
import { reachFor, steerTo } from "./driver";
import { type Chaser, Gunner, STRAIGHT } from "./gunner";
import { ItemUser, type Move, type Outlook } from "./itemUser";
import type { Random } from "./random";
import type { Route, RoutePosition } from "./route";

/** Решения 10 раз в секунду, управление каждый такт. */
const THINK_TICKS = 6;
/** Выбранную линию бот держит хотя бы столько, секунды. */
const HOLD_SECONDS = 0.5;
/** Расстояние между тремя боковыми линиями, метры. */
const LANE_WIDTH = 2.9;
const LANES = [0, -1, 1];
/** Ловушка на пути: можно уйти и на крайние линии. */
const WIDE_LANES = [0, -1, 1, -2, 2];
/** Меньше этого между серединами машин поперёк дороги — уже касание, метры. */
const SIDE_CLEARANCE = 2.4;
/** Машины ближе этого вдоль дороги едут бок о бок. */
const ALONGSIDE = 5.2;
/** Как далеко вперёд замечать соперников. */
const SIGHT = 32;
/** Соперник ближе этого позади и впереди мешает дрифтовать, метры. */
const CROWD = { back: 7, front: 14 };
/** Ушёл с гоночной линии дальше этого — занос вынесет к борту, метры. */
const OFF_LINE = 0.8;
/** С таким рулём занос ещё не начинается. */
const EASE = DRIFT.steer - 0.02;
/** Насколько далеко назад виден преследователь. */
const MIRROR = 32;
/** За сколько метров до полосы подзарядки начинать на неё сворачивать. */
const DETOUR_FROM = 40;
/** За сколько секунд машина переходит с гоночной линии на полосу. */
const DETOUR_SECONDS = 1.3;
/** За сколько метров до развилки выбирать ветку. */
const FORK_FROM = 70;
/** Сколько секунд сильный бот готов отдать за заряд, когда их 0, 1, 2 и 3. */
const CHARGE_WORTH = [0.9, 0.4, 0.05, 0];
/** И за то, чтобы не ехать узкой веткой в хвосте у соперника. */
const TRAFFIC_WORTH = 0.4;
/** Соперники дальше этого в бою не участвуют, метры. */
const FIGHT_RANGE = 45;
/** Ракете столько секунд до бота: пора закрываться щитом. */
const ROCKET_SOON = 0.9;
/** Ракета за столько секунд до удара уже в радиусе волны. */
const SWAT_SECONDS = 0.18;
/** Ракета с дистанции больше этой летит долго: на такой прицел бот не отвечает, метры. */
const AIM_NEAR = 60;
/** Ловушку ближе этого уже не объехать, метры. */
const TRAP_NEAR = 9;
/** За сколько метров до ряда бот выбирает ящик. */
const CRATES_FROM = { line: 46, charge: 58, full: 70 } as const;
/** А за столько освобождает под него слот. */
const ROW_NEAR = 45;
/** К ящику бот сворачивает резче, чем меняет полосу. */
const SWERVE = 1.4;
/** Дороже этого крюк за ящиком того не стоит. */
const CRATE_LIMIT = 3.6;
/** Ловушка ближе этого к цели объезда мешает до неё доехать, метры. */
const TRAP_BESIDE = 14;
/** Насколько далеко вперёд смотреть, хватит ли места для нитро, метры. */
const NITRO_SIGHT = 80;
/** Ближе этого к отрыву на трамплине бот не тормозит: сбросить скорость там — упасть в русло, метры. */
const NO_BRAKE = 16;
/** Запас к скорости, с которой до площадки долетают. */
const JUMP_SPARE = 1.12;
/** Медленнее этого бот не тормозит, чтобы не встать, м/с. */
const CREEP = 5;

/** Соперник глазами бота. */
interface Seen {
  /** На сколько метров впереди. Минус — сзади. */
  gap: number;
  offset: number;
  speed: number;
  /** Как быстро смещается вправо, м/с. */
  drift: number;
}

/** Ловушка глазами бота. */
interface Hazard {
  gap: number;
  offset: number;
  /** Ближе этого к середине ловушки ехать нельзя, метры. */
  reach: number;
  cost: number;
}

/** Как быстро бот перестраивается, м/с. */
const shiftRate = (speed: number): number => clamp(speed * 0.22, 1, 5);

/** Решение, которое сработает после задержки реакции. */
interface Decision {
  at: number;
  lane: number;
  follow: number;
  /** В кого или в какой ящик стрелять. */
  fireAt: Racer | Crate | null;
  trap: boolean;
  /** Применить или выбросить этот предмет. Пока бот нажимал, слот мог смениться. */
  item: ItemId | null;
  move: Move | null;
}

/** Куда бот сворачивает с гоночной линии: полоса подзарядки или ящик. */
interface Goal {
  id: string;
  /** Метры маршрута и сдвиг от центра дороги. */
  from: number;
  to: number;
  offset: number;
}

/** Что летает и лежит на трассе. */
type Field = Simulation["field"];
type Row = Field["rows"][number];
const EMPTY: Field = { traps: [], rockets: [], rows: [], charges: [] };
const IDLE = createCommands();

/**
 * Соперник. Видит то же, что человек, и отдаёт те же команды: руль, тормоз,
 * выстрел, ловушка, предмет. Держит гоночную линию или одну из двух соседних, объезжает
 * машины и ловушки впереди. Сложность задают запас в поворотах, реакция и ошибки.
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
  /** Полоса, которую бот уже выбрал, но руки до неё ещё не дошли. Думает он от неё, иначе метался бы между двумя. */
  private intent = 0;
  private intentSince = -Infinity;
  /** Для какого круга ветка уже выбрана. */
  private forkLap = -1;
  /** Ошибка: на время меняет запас в поворотах. */
  private slip = { pace: 1, until: 0 };
  /** Задержка на старте, такты. */
  private readonly launch: number;
  /** Оружие. Без него бот только едет. */
  private readonly fight: BotFight | null;
  private readonly gunner: Gunner | null;
  private readonly items: ItemUser | null;
  /** Дрифт. null — бот его не умеет. */
  private readonly drifter: Drifter | null;
  /** На прошлом такте бот тормозил. */
  private braked = false;
  /** Рядом машина или ловушка на пути: сейчас не до дрифта. */
  private crowded = false;
  private readonly orders = createCommands();
  /** Куда бот сворачивает, и насколько он уже там, 0–1. */
  private detour: Goal | null = null;
  private pull = 0;
  /** С какого такта выбранный ящик уже не свободен: бот замечает это не сразу. */
  private lost = Infinity;
  /** Сдвиг этого места от центра дороги, метры. */
  private strip = 0;
  /** На сколько секунд каждая ветка дольше главного пути. */
  private readonly costs = new Map<Route, number>();
  /** Какие ловушки бот заметил, а какие проглядел и на каком круге. Проглядел — на следующем увидит снова. */
  private readonly noticed = new Map<number, { sees: boolean; lap: number }>();

  constructor(routes: readonly Route[], skill: BotSkill, random: Random, fight?: BotFight) {
    this.routes = routes;
    this.skill = skill;
    this.random = random;
    this.fight = fight ?? null;
    this.gunner = fight ? new Gunner(fight, random) : null;
    this.items = fight ? new ItemUser(fight.plan ?? "charge", random) : null;
    this.drifter = skill.drift ? new Drifter(skill.drift) : null;
    this.route = routes[0];
    this.launch = Math.round((0.1 + random() * 0.25) * 60);
  }

  drive(self: Racer, all: readonly Racer[], out: Commands, field: Field = EMPTY): void {
    Object.assign(out, IDLE);
    this.tick += 1;
    if (this.tick <= this.launch) {
      out.brake = true;
      return;
    }

    this.gunner?.watch(self, 1 / 60);
    const speed = Math.max(0, localVelocity(self.car).forward);
    const me = this.chooseBranch(self, this.locate(self), all, field.traps);
    if (this.tick % THINK_TICKS === 0) this.think(self, me, speed, all, field);
    while (this.pending.length > 0 && this.pending[0].at <= this.tick) {
      const next = this.pending.shift()!;
      this.follow = next.follow;
      // Пока бот нажимал, цель могла уйти или смениться на ту, что его не видела.
      const mark = next.fireAt;
      out.fire ||= mark !== null && ("race" in mark ? this.gunner!.locked(mark) : self.prize?.crate === mark);
      out.trap ||= next.trap;
      const same = next.item !== null && next.item === self.fighter.item;
      out.boost ||= same && next.move === "use";
      out.dump ||= same && next.move === "dump";
      this.lane = next.lane;
    }

    // Перестроение занимает время и на малой скорости идёт медленнее.
    this.shift = approach(this.shift, this.lane * LANE_WIDTH, shiftRate(speed) / 60);
    if (this.detour) this.strip = this.pull < 0.2 ? this.detour.offset : approach(this.strip, this.detour.offset, (SWERVE * shiftRate(speed)) / 60);
    this.pull = approach(this.pull, this.detour ? 1 : 0, 1 / (60 * DETOUR_SECONDS));

    const { def, car } = self;
    const goal = me.r + reachFor(def, speed);
    out.steer = steerTo(def, car, speed, this.route.point(goal, this.offsetAt(goal, this.shift)));
    out.brake = speed > CREEP && !this.committed(self, me.r) && this.mustBrake(self, me.r, speed);
    if (self.flying) out.trap = false;
    if (!self.drift.on) return;
    this.drifter?.drive(self, this.route.point(goal, this.offsetAt(goal, this.shift)), this.busy, out);
    // Обычное торможение в повороте, пусть и короткое, занос начинать не должно: на отпускании бот чуть распрямляет руль.
    if (this.braked && !out.brake && !this.drifter?.entering) out.steer = clamp(out.steer, -EASE, EASE);
    this.braked = out.brake;
  }

  /** Сейчас не до заноса: рядом соперник, бот объезжает кого-то или едет за ящиком. */
  private get busy(): boolean {
    return this.crowded || Math.abs(this.shift) > OFF_LINE || this.pull > 0.15 || this.tick < this.slip.until;
  }

  /** Место на своём маршруте. Если машину вытеснили на другую ветку, маршрут меняется. */
  private locate(self: Racer): RoutePosition {
    const { car, location } = self;
    const here = this.route.locate(location, car);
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
    const here = route.locate(location, car)!;
    this.route = route;
    // Линии маршрутов разные: начинаем с того места, где машина сейчас, и сходимся плавно.
    this.shift = here.offset - route.ideal(here.r) * this.skill.line;
    return here;
  }

  private offsetAt(r: number, shift: number): number {
    const limit = this.route.limit(r);
    const usual = clamp(this.route.ideal(r) * this.skill.line + shift, -limit, limit);
    return usual + (this.strip - usual) * this.pull;
  }

  /** Где бот окажется через gap метров, если выберет эту полосу: сразу на неё не перепрыгнуть. */
  private soon(r: number, gap: number, lane: number, speed: number): number {
    const t = Math.max(0, gap) / Math.max(5, speed);
    const shift = approach(this.shift, lane * LANE_WIDTH, shiftRate(speed) * t);
    const pull = approach(this.pull, this.detour ? 1 : 0, t / DETOUR_SECONDS);
    const limit = this.route.limit(r + gap);
    const usual = clamp(this.route.ideal(r + gap) * this.skill.line + shift, -limit, limit);
    return usual + (this.strip - usual) * pull;
  }

  private see(others: readonly Racer[], self: Racer, me: RoutePosition): Seen[] {
    const seen: Seen[] = [];
    for (const o of others) {
      if (o === self || !o.solid) continue;
      const at = this.route.locate(o.location, o.car);
      if (!at) continue;
      const gap = this.route.ahead(me.r, at.r);
      if (gap < -10 || gap > SIGHT) continue;
      const p = this.route.center(at.r);
      const { vx, vy } = o.car;
      seen.push({ gap, offset: at.offset, speed: vx * p.tx + vy * p.ty, drift: vx * p.ty - vy * p.tx });
    }
    return seen;
  }

  private think(
    self: Racer,
    me: RoutePosition,
    speed: number,
    all: readonly Racer[],
    { traps, rockets, rows }: Field,
  ): void {
    const seen = self.ghost ? [] : this.see(all, self, me);
    const hazards = self.ghost ? [] : this.spot(traps, self, me);
    this.crowded = seen.some((o) => o.gap > -CROWD.back && o.gap < CROWD.front) || hazards.some((h) => h.gap < SIGHT);
    this.chooseDetour(self, me, speed, seen, hazards, rows);
    const held = (this.tick - this.intentSince) / 60 < HOLD_SECONDS;
    const lane = held ? this.intent : this.chooseLane(me, speed, seen, hazards);
    if (lane !== this.intent) {
      this.intent = lane;
      this.intentSince = this.tick;
    }
    this.orders.fire = false;
    this.orders.trap = false;
    let move: Move | null = null;
    if (this.gunner) {
      const bend = this.bendAhead(me.r, self.aim?.distance ?? 0);
      const here = Math.abs(this.route.center(me.r).curvature);
      const threat = this.route.incoming(rockets, self);
      this.gunner.think(self, THINK_TICKS / 60, this.chasers(self, me, all), bend, here, this.passedRow(me, rows), threat, this.orders);
      move = this.items!.think(self, THINK_TICKS / 60, this.outlook(self, me, speed, all, hazards, threat, rows));
    }
    this.pending.push({
      at: this.tick + Math.round(this.skill.reaction * 60),
      lane,
      follow: this.followSpeed(me, seen),
      fireAt: this.orders.fire ? this.gunner!.mark : null,
      trap: this.orders.trap,
      item: move ? self.fighter.item : null,
      move,
    });
    this.maybeSlip();
  }

  /** Угрозы и место для нитро. */
  private outlook(self: Racer, me: RoutePosition, speed: number, all: readonly Racer[], hazards: readonly Hazard[], threat: Threat | null, rows: readonly Row[]): Outlook {
    const { car } = self;
    const flying = threat !== null && threat.eta! < ROCKET_SOON;
    const rivals = all.filter((o) => o !== self && o.race.finish === null);
    const lag = this.skill.reaction;
    const ahead = this.offsetAt(me.r + TRAP_NEAR / 2, this.shift);
    return {
      clear: this.clearAhead(self, me.r, speed),
      aimed: all.some((o) => o.aim?.target === self && o.aim.distance < AIM_NEAR && o.fighter.denial("front") === null),
      struck: flying || hazards.some((h) => h.gap < TRAP_NEAR && Math.abs(h.offset - ahead) < h.reach),
      nearest: Math.min(...all.filter((o) => o !== self && o.solid).map((o) => hypot(o.car.x - car.x, o.car.y - car.y))),
      bending: Math.abs(this.route.center(me.r).curvature) > STRAIGHT,
      swat: threat !== null && threat.eta! > lag && threat.eta! < lag + SWAT_SECONDS,
      exposed: rivals.length > 0 ? rivals.filter((o) => o.fighter.frenzy === 0 && o.fighter.shield === 0 && o.fighter.grounded === 0).length / rivals.length : 0,
      first: all.every((o) => o === self || (o.race.finish === null && o.distance <= self.distance)),
      row: self.race.lap > 0 && rows.some((row) => {
        const gap = this.route.ahead(me.r, this.route.along(MAIN, row.at)!);
        return gap > 0 && gap < ROW_NEAR && openAhead(self, row) && row.crates.some((c) => c.wait === 0);
      }),
      company: all.some((o) => o !== self && o.race.finish === null && Math.abs(o.distance - self.distance) < FIGHT_RANGE),
    };
  }

  /** Сколько метров впереди повороты не требуют сбросить нынешнюю скорость. */
  private clearAhead(self: Racer, r: number, speed: number): number {
    const need = (this.skill.pace * self.def.grip) / Math.max(1, speed * speed);
    for (let d = 0; d < NITRO_SIGHT; d += 4) {
      if (Math.abs(this.route.curvature(r + d, this.skill.line, this.shift)) > need) return d;
    }
    return NITRO_SIGHT;
  }

  /** Ряд ящиков только что остался позади: туда же поедут и остальные. */
  private passedRow(me: RoutePosition, rows: readonly Row[]): boolean {
    return rows.some((row) => {
      const behind = -this.route.ahead(me.r, this.route.along(MAIN, row.at)!);
      return behind > 2 && behind < 9;
    });
  }

  /** Чужие ловушки впереди, которые бот заметил. */
  private spot(traps: readonly Trap[], self: Racer, me: RoutePosition): Hazard[] {
    const hazards: Hazard[] = [];
    for (const trap of traps) {
      if (trap.owner === self.id) continue;
      const at = this.route.locate(trap.location, trap);
      if (!at) continue;
      const gap = this.route.ahead(me.r, at.r);
      const known = this.noticed.get(trap.id);
      const { lap } = self.race;
      const recalls = known?.sees === true && known.lap < lap;
      if (gap < 0 || gap > ((recalls ? this.fight?.recall : this.fight?.sight) ?? SIGHT)) continue;
      if (!known || (!known.sees && known.lap < lap)) {
        this.noticed.set(trap.id, { sees: this.random() < (this.fight?.notice ?? 1), lap });
      }
      if (!this.noticed.get(trap.id)!.sees) continue;
      const mine = trap.def.kind === "mine";
      const reach = trap.halfWidth + self.def.width / 2 + 0.25;
      hazards.push({ gap, offset: at.offset, reach, cost: mine ? 5 : 3 });
    }
    return hazards;
  }

  private chasers(self: Racer, me: RoutePosition, all: readonly Racer[]): Chaser[] {
    const out: Chaser[] = [];
    for (const o of all) {
      if (o === self || !o.solid) continue;
      const at = this.route.locate(o.location, o.car);
      if (!at) continue;
      const behind = -this.route.ahead(me.r, at.r);
      if (behind > 0 && behind < MIRROR) {
        out.push({ behind, aside: Math.abs(at.offset - me.offset) });
      }
    }
    return out;
  }

  /** Самый крутой изгиб дороги на ближайших метрах. */
  private bendAhead(r: number, metres: number): number {
    let bend = 0;
    for (let d = 0; d <= metres; d += 4) {
      bend = Math.max(bend, Math.abs(this.route.center(r + d).curvature));
    }
    return bend;
  }

  /** Свернуть на полосу подзарядки или к ящику. Что ближе, то и важнее. */
  private chooseDetour(self: Racer, me: RoutePosition, speed: number, seen: readonly Seen[], hazards: readonly Hazard[], rows: readonly Row[]): void {
    const was = this.detour;
    this.detour = null;
    let nearest = Infinity;
    const free = (goal: Goal) => {
      const [from, to] = [goal.from, goal.to].map((r) => this.route.ahead(me.r, r));
      return !hazards.some((h) => h.gap > from - TRAP_BESIDE && h.gap < to + TRAP_BESIDE && Math.abs(h.offset - goal.offset) < h.reach);
    };
    const consider = (goal: Goal | null) => {
      if (!goal) return;
      const from = this.route.ahead(me.r, goal.from);
      if (from >= nearest || this.route.ahead(me.r, goal.to) < 0) return;
      nearest = from;
      this.detour = goal;
    };
    for (const strip of this.chargeStrips(self)) if (this.route.ahead(me.r, strip.from) < DETOUR_FROM && free(strip)) consider(strip);
    for (const row of rows) consider(this.chooseCrate(self, me, speed, seen, free, row, was));
  }

  /** Полосы подзарядки, если батарея пуста. */
  private chargeStrips({ race, fighter }: Racer): Goal[] {
    const { fight, route } = this;
    if (!fight || race.lap === 0 || race.finish !== null || fighter.energy > fight.recharge) return [];
    return route.strips
      .filter(({ id }) => !race.strips.includes(id))
      .map(({ id, path, from, to, offset }) => ({ id, from: route.along(path, from)!, to: route.along(path, to)! - 8, offset }));
  }

  /**
   * Свободный ящик в ряду впереди. Что в нём, бот не знает. Лёгкий едет к
   * ближайшему, средний уступает тот, к которому соперник ближе, сильный
   * считает, где все окажутся у ряда, и помнит, когда ящик вернётся.
   */
  private chooseCrate(
    self: Racer,
    me: RoutePosition,
    speed: number,
    seen: readonly Seen[],
    free: (goal: Goal) => boolean,
    row: Row,
    was: Goal | null,
  ): Goal | null {
    const { id, at, crates } = row;
    if (!this.fight || self.fighter.item !== null || !openAhead(self, row)) return null;
    const plan = this.fight.plan ?? "charge";
    const r = this.route.along(MAIN, at)!;
    const gap = this.route.ahead(me.r, r);
    if (gap <= 0 || gap > CRATES_FROM[plan]) return null;
    const eta = gap / Math.max(8, speed);
    const line = this.offsetAt(r, this.shift);
    const limit = this.route.limit(r);
    const claimed = plan === "line" ? new Set<number>() : this.claims(seen, gap, eta, crates);
    let best: Goal | null = null;
    let least = CRATE_LIMIT;
    crates.forEach(({ offset, wait }, i) => {
      const goal = { id: `${id}:${i}`, from: r, to: r, offset: clamp(offset, -limit, limit) };
      const back = wait / 60;
      const same = was?.id === goal.id;
      if (wait > 0 && !(plan === "full" && back < eta - 0.2)) {
        // Ящик взяли у бота перед носом: увидит он это через свою обычную задержку.
        if (!same) return;
        this.lost = Math.min(this.lost, this.tick);
        if ((this.tick - this.lost) / 60 >= this.skill.reaction) return;
      }
      if (!free(goal)) return;
      const run = Math.abs(goal.offset - me.offset);
      let cost = 0.11 * Math.abs(goal.offset - (plan === "line" ? me.offset : line)) - (same ? 0.4 : 0);
      if (run > SWERVE * shiftRate(speed) * eta + 1.2) cost += 4;
      if (plan !== "line") {
        if (claimed.has(i)) cost += plan === "full" ? 2.4 : 1.8;
        for (const o of seen) {
          // Между ботом и ящиком чужой борт.
          const between = Math.abs(o.gap) <= ALONGSIDE && (goal.offset - me.offset) * (o.offset - me.offset) > 0 && Math.abs(o.offset - me.offset) < run + SIDE_CLEARANCE;
          if (between) cost += 2;
        }
      }
      if (cost < least) {
        least = cost;
        best = goal;
      }
    });
    if ((best as Goal | null)?.id !== was?.id) this.lost = Infinity;
    return best;
  }

  /** Какие ящики заберут те, кто впереди: каждый по очереди берёт ближайший к себе. Сильный видит и куда они смещаются. */
  private claims(seen: readonly Seen[], gap: number, eta: number, crates: Row["crates"]): Set<number> {
    const drift = this.fight?.plan === "full" ? Math.min(1, eta) : 0;
    const taken = new Set<number>();
    for (const o of seen.filter((q) => q.gap > -2 && q.gap < gap).sort((a, b) => b.gap - a.gap)) {
      const there = o.offset + o.drift * drift;
      let near = -1;
      crates.forEach(({ offset, wait }, i) => {
        if (wait > 0 || taken.has(i)) return;
        if (near < 0 || Math.abs(offset - there) < Math.abs(crates[near].offset - there)) near = i;
      });
      if (near >= 0) taken.add(near);
    }
    return taken;
  }

  private chooseLane(
    me: RoutePosition,
    speed: number,
    seen: readonly Seen[],
    hazards: readonly Hazard[],
  ): number {
    let best = this.intent;
    let bestCost = Infinity;
    for (const lane of hazards.length > 0 ? WIDE_LANES : LANES) {
      let cost = Math.abs(lane) * 0.4 + (lane === this.intent ? 0 : 0.25);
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
        } else if (o.gap < 0 && aside < SIDE_CLEARANCE && lane !== this.intent && o.speed > speed) {
          // Сзади догоняют: не бросаться под нос.
          cost += 1;
        }
      }
      for (const h of hazards) {
        const aside = Math.abs(this.soon(me.r, h.gap, lane, speed) - h.offset);
        // Если не объехать совсем, лучше задеть край. Ближняя ловушка важнее дальней.
        if (aside < h.reach) cost += (h.cost + (h.reach - aside)) * (1 - 0.5 * Math.min(1, h.gap / SIGHT / 2));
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

  /** Уже летит или вот-вот оторвётся: тормозить поздно. */
  private committed(self: Racer, r: number): boolean {
    const { jump } = this.route;
    if (self.flying) return true;
    const left = jump ? this.route.ahead(r, this.route.along(jump.path, jump.lip)!) : -1;
    return left > 0 && left < NO_BRAKE;
  }

  /**
   * Трамплин впереди лучше объехать: машина не наберёт скорость, пробита или на
   * подъезде и площадке лежат ловушки, которые бот помнит.
   */
  private fearsJump(self: Racer, traps: readonly Trap[]): boolean {
    const { jump } = this.routes[0];
    if (!jump) return false;
    const { def, fighter, car } = self;
    const speed = Math.max(0, localVelocity(car).forward);
    const left = jump.lip - self.location.s;
    const pull = def.engineAccel * (1 - (speed / def.maxSpeed) * (speed / def.maxSpeed)) * 0.7;
    if (Math.sqrt(speed * speed + 2 * pull * left) < jump.speed * JUMP_SPARE || fighter.breach > 0 || fighter.drag > 0) return true;
    const known = traps.filter((t) => t.owner !== self.id && t.location.path === jump.path && t.location.s > jump.from - 30 && t.location.s < jump.to + 25 && this.noticed.get(t.id)?.sees);
    return known.length >= 2;
  }

  private mustBrake(self: Racer, r: number, speed: number): boolean {
    if (speed > this.follow + 1) return true;
    const { def } = self;
    const rush = this.drifter && self.drift.on ? this.drifter.rush(self, this.busy) : 1;
    const pace = this.skill.pace * (this.tick < this.slip.until ? this.slip.pace : 1) * rush * rush;
    const stopping = (speed * speed) / (2 * def.brakeDecel) + 6;
    for (let d = 0; d <= stopping; d += 2) {
      const usual = this.route.curvature(r + d, this.skill.line, this.shift);
      const onStrip = this.pull > 0 ? this.route.curvature(r + d, 0, this.strip) : usual;
      const bend = Math.abs(usual + (onStrip - usual) * this.pull);
      const limit2 = (pace * def.grip) / Math.max(1e-4, bend);
      if (speed * speed > limit2 + 2 * def.brakeDecel * 0.8 * d) return true;
    }
    return false;
  }

  /** Перед развилкой выбрать ветку на этот круг. */
  private chooseBranch(self: Racer, me: RoutePosition, all: readonly Racer[], traps: readonly Trap[]): RoutePosition {
    const { location, race } = self;
    if (location.path !== MAIN || this.forkLap === race.lap) return me;
    const fork = this.routes.find((r) => {
      const to = r.forkAt - location.s;
      return to > 0 && to < FORK_FROM;
    });
    if (!fork) return me;
    this.forkLap = race.lap;
    const route = this.fearsJump(self, traps) || this.wantsFork(self, me, all, fork) ? fork : this.routes[0];
    return route === this.route ? me : this.takeRoute(route, self);
  }

  /** Свернуть на ветку: она дольше, зато на ней заряд. */
  private wantsFork(self: Racer, me: RoutePosition, all: readonly Racer[], fork: Route): boolean {
    const { energy } = self.fighter;
    // Быстрая ветка узкая: если впереди близко едут, другая заманчивее.
    const busy = this.see(all, self, me).some((o) => o.gap > 4 && o.gap < 22);
    switch (this.fight?.plan) {
      case "line":
        return false;
      case "charge":
        return energy <= 1;
      case "full": {
        // Без соперников рядом заряд подождёт, а время не вернётся.
        const fighting = all.some((o) => o !== self && o.race.finish === null && Math.abs(o.distance - self.distance) < FIGHT_RANGE);
        const worth = CHARGE_WORTH[energy] * (fighting ? 1 : 0.4) + (busy ? TRAFFIC_WORTH : 0);
        return this.costOf(fork, self) < worth;
      }
      default: {
        // С пустой батареей ветка с полосой нужнее быстрой.
        const empty = this.fight !== null && energy <= this.fight.recharge;
        return this.random() < (empty ? 1 : this.skill.longWay + (busy ? 0.3 : 0));
      }
    }
  }

  /** На сколько секунд круг через ветку дольше обычного. */
  private costOf(fork: Route, { def }: Racer): number {
    let cost = this.costs.get(fork);
    if (cost === undefined) {
      const { pace, line } = this.skill;
      cost = fork.lapSeconds(def, pace, line) - this.routes[0].lapSeconds(def, pace, line);
      this.costs.set(fork, cost);
    }
    return cost;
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
