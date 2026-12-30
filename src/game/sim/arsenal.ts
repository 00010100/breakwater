import { CRATE_HALF, ITEMS } from "../content/items";
import type { OilDef, RearDef, RocketDef, ShotgunDef } from "../content/weapons";
import { WIDEST } from "../content/cars";
import { clamp } from "./car";
import { atan2, cos, hypot, sin } from "./math";
import type { Racer } from "./racer";
import type { Vec2 } from "./spline";
import { list, type StateIO } from "./state";
import { firstWall, locate, pathOf, type Track } from "./track";
import type { CrateLine } from "./crates";
import { armed, enterCircle, inBlast, layTrap, type Trap, trapAt, wheelsInOil } from "./traps";
import type { Cause, Commands, Impact, ModuleSlot, WorldEvent } from "./types";

/** Ракета в полёте: обычная из переднего модуля или перехватчик. */
export interface Rocket {
  id: number;
  def: Pick<RocketDef, "damage" | "speed" | "range" | "life" | "radius">;
  owner: Racer;
  x: number;
  y: number;
  /** Положение на прошлом такте: рендер интерполирует между ними. */
  px: number;
  py: number;
  /** Направление полёта, радианы. У обычной ракеты не меняется. */
  heading: number;
  /** Перехватчик сам ищет цель и доворачивает на неё. */
  seeker: boolean;
  /** За кем он сейчас летит. */
  homing: Racer | null;
  /** Сколько метров и секунд ещё пролетит. */
  left: number;
  life: number;
}

/** Зазор между задним бампером и пятном масла, метры. */
const OIL_GAP = 0.3;
/** Середина мины ложится так далеко за бампером: там она успевает поймать ракету, метры. */
const MINE_GAP = 1.5;
/** Ближе этого к точке возврата ловушек не ставят, метры. */
const RETURN_CLEAR = 6;
/** Решётка кончается за последней машиной, метры. */
const GRID_TAIL = 6;
/** Возраст ловушки в снимке: сотые доли секунды, дольше десяти минут она не лежит. */
const AGE_STEP = 0.01;
const AGE_LIMIT = 60000;

/**
 * Всё оружие заезда: ракеты в полёте и ловушки на дороге.
 * Порядок внутри такта задаёт Simulation: команды → физика → попадания.
 */
export class Arsenal {
  rockets: Rocket[] = [];
  traps: Trap[] = [];
  private readonly track: Track;
  private readonly racers: readonly Racer[];
  /** Ряды ящиков: внутри них ловушек не бывает. */
  private readonly rows: readonly Pick<CrateLine, "at">[];
  private nextId = 1;

  constructor(track: Track, racers: readonly Racer[], rows: readonly Pick<CrateLine, "at">[]) {
    this.track = track;
    this.racers = racers;
    this.rows = rows;
    for (const r of racers) r.free = (at) => !this.traps.some((t) => t.owner !== r.id && hypot(t.x - at.x, t.y - at.y) < RETURN_CLEAR);
  }

  /** Что летит и лежит. Оружие хозяина известно заранее, в снимке его нет. */
  sync(io: StateIO): void {
    const ownerOf = (id = this.racers[0].id): Racer => {
      const owner = this.racers[io.int(this.racers.findIndex((r) => r.id === id))];
      if (!owner) throw new RangeError("В снимке чужая машина");
      return owner;
    };
    this.nextId = io.int(this.nextId);
    this.rockets = list(io, this.rockets, (r) => {
      const owner = ownerOf(r?.owner.id);
      const id = io.int(r?.id ?? 0);
      const x = io.num(r?.x ?? 0);
      const y = io.num(r?.y ?? 0);
      const heading = io.num(r?.heading ?? 0);
      const left = io.num(r?.left ?? 0);
      const life = io.num(r?.life ?? 0);
      const seeker = io.flag(r?.seeker ?? false);
      const homing = io.flag(r ? r.homing !== null : false) ? ownerOf(r?.homing?.id) : null;
      const def = seeker ? ITEMS.interceptor : (owner.fighter.loadout.front as RocketDef);
      return r ?? { id, def, owner, x, y, px: x, py: y, heading, seeker, homing, left, life };
    });
    // Ловушек к концу гонки много: пишем только то, чего не вывести из места и хозяина.
    const known = new Map(this.traps.map((t) => [t.id, t]));
    this.traps = list(io, this.traps, (t) => {
      const owner = ownerOf(t?.owner);
      const id = io.int(t?.id ?? 0);
      const x = io.num(t?.x ?? 0);
      const y = io.num(t?.y ?? 0);
      const age = io.int(Math.min(AGE_LIMIT, Math.round((t?.age ?? 0) / AGE_STEP))) * AGE_STEP;
      if (t) return t;
      const old = known.get(id);
      if (old && old.owner === owner.id && old.x === x && old.y === y) return { ...old, age };
      return trapAt(this.track, { id, def: owner.fighter.loadout.rear, owner: owner.id, x, y, age });
    });
  }

  /** Пуск и сброс по командам машин. */
  use(commands: readonly Commands[], events: WorldEvent[]): void {
    this.racers.forEach((racer, i) => {
      if (commands[i].fire && this.spend(racer, "front")) {
        const def = racer.fighter.loadout.front;
        if (def.kind === "rocket") this.launch(racer, def, events);
        else this.shoot(racer, def, events);
      }
      if (commands[i].trap) this.drop(racer, events);
      if (commands[i].boost) this.useItem(racer, events);
      if (commands[i].dump) this.dump(racer);
    });
  }

  /** Готов ли модуль. Отказ говорит, чего не хватает. */
  private ready(racer: Racer, slot: ModuleSlot): boolean {
    if (racer.race.finish !== null) return false;
    const reason = racer.canFight ? racer.fighter.denial(slot) : "locked";
    if (reason) racer.events.push({ type: "denied", slot, reason });
    return reason === null;
  }

  private spend(racer: Racer, slot: ModuleSlot): boolean {
    if (!this.ready(racer, slot)) return false;
    racer.fighter.spend(slot);
    return true;
  }

  /** Третий слот: заряда не просит и своего таймера не имеет. */
  private useItem(racer: Racer, events: WorldEvent[]): void {
    if (racer.race.finish !== null) return;
    const reason = racer.itemDenial();
    if (reason) {
      racer.events.push({ type: "denied", slot: "item", reason });
      return;
    }
    const { x, y } = racer.car;
    const item = racer.fighter.useItem(racer.events);
    events.push({ type: "use", x, y, by: racer.id, item });
    if (item === "impulse") this.shove(racer);
    if (item === "frenzy") racer.spur();
    if (item === "emp") this.jam(racer);
    if (item === "interceptor") this.release(racer, ITEMS.interceptor, racer.car.heading, true);
  }

  /** Выбросить предмет: цель и заряд не нужны, на дорогу ничего не падает. Пустой слот — ничего и не случилось. */
  private dump({ race, fighter, events }: Racer): void {
    if (race.finish !== null || fighter.item === null) return;
    events.push({ type: "dumped", item: fighter.item });
    fighter.item = null;
  }

  /** Импульс: кто ближе, того толкает сильнее. */
  private shove(racer: Racer): void {
    const { radius, push } = ITEMS.impulse;
    for (const { victim, gap } of this.around(racer, radius)) {
      this.report(racer.id, victim, { cause: "impulse", result: victim.push(racer.car, push * (1 - gap / radius / 2)), damage: 0, slowed: 0 });
    }
  }

  /** ЭМИ: оружие соперников рядом молчит. */
  private jam(racer: Racer): void {
    const { radius, seconds } = ITEMS.emp;
    for (const { victim } of this.around(racer, radius)) {
      const guard = victim.fighter.guard();
      if (!guard) victim.fighter.jam = seconds;
      this.report(racer.id, victim, { cause: "emp", result: guard ?? "hit", damage: 0, slowed: 0 });
    }
  }

  /** Соперники не дальше radius от машины, между серединами. */
  private around(racer: Racer, radius: number): { victim: Racer; gap: number }[] {
    return this.racers
      .filter((r) => r !== racer && r.solid)
      .map((victim) => ({ victim, gap: hypot(victim.car.x - racer.car.x, victim.car.y - racer.car.y) }))
      .filter(({ gap }) => gap <= radius);
  }

  /** Дробь долетает в тот же миг. Сколько бы зарядов ни попало, удар по цели один. */
  private shoot(racer: Racer, def: ShotgunDef, events: WorldEvent[]): void {
    const { x, y, heading } = racer.car;
    const shots = pelletsOf(this.track, racer, def, this.racers);
    events.push({ type: "shot", x, y, heading, by: racer.id, ends: shots.map((s) => ({ ...s.end, hit: s.victim !== null })) });
    for (const victim of new Set(shots.map((s) => s.victim))) {
      if (!victim) continue;
      const hits = shots.filter((s) => s.victim === victim).length;
      this.strike(racer.id, victim, "shotgun", def.damage * hits);
    }
  }

  private launch(racer: Racer, def: RocketDef, events: WorldEvent[]): void {
    const { car } = racer;
    this.release(racer, def, racer.aim ? racer.aim.heading : car.heading, false);
    events.push({ type: "launch", x: car.x, y: car.y, by: racer.id });
  }

  /** Ракета начинает путь от середины машины: цель вплотную к бамперу тоже считается. Цель для пуска не нужна. */
  private release(racer: Racer, def: Rocket["def"], heading: number, seeker: boolean): void {
    const { x, y } = racer.car;
    const left = def.range + racer.def.length / 2;
    this.rockets.push({ id: this.nextId++, def, owner: racer, x, y, px: x, py: y, heading, seeker, homing: null, left, life: def.life });
  }

  /**
   * Перехватчик держит цель, пока видит её перед собой, а потерял — летит прямо и
   * ищет дальше. Знает только, где машины сейчас: дорогу и чужие нажатия не читает.
   */
  private guide(rocket: Rocket, dt: number): void {
    if (!rocket.seeker) return;
    const { turn, hold } = ITEMS.interceptor;
    if (rocket.homing && !this.holds(rocket, rocket.homing, hold)) rocket.homing = null;
    rocket.homing ??= pickMark(this.track, rocket, rocket.owner, this.racers);
    if (rocket.homing) rocket.heading += clamp(bearing(rocket, rocket.homing.car), -turn * dt, turn * dt);
  }

  private holds(rocket: Rocket, target: Racer, cone: number): boolean {
    return target.solid && Math.abs(bearing(rocket, target.car)) <= cone && firstWall(this.track, rocket, target.car) === null;
  }

  /** Сначала место, потом заряд: за отказ ничего не списывается. */
  private drop(racer: Racer, events: WorldEvent[]): void {
    const { car, id } = racer;
    if (!this.ready(racer, "rear")) return;
    const def = racer.fighter.loadout.rear;
    const back = racer.def.length / 2 + (def.kind === "oil" ? def.length / 2 + OIL_GAP : MINE_GAP);
    const at = { x: car.x - sin(car.heading) * back, y: car.y - cos(car.heading) * back };
    const trap = layTrap(this.track, this.traps, { id: this.nextId, def, owner: id, ...at }, this.banned(racer, def));
    if (!trap) {
      racer.events.push({ type: "denied", slot: "rear", reason: "room" });
      return;
    }
    this.nextId += 1;
    racer.fighter.spend("rear");
    this.traps.push(trap);
    events.push({ type: "drop", x: trap.x, y: trap.y, by: id, trap: def.kind });
  }

  /** Где ловушке не место: на решётке, пока с неё не уехали, внутри ряда ящиков и там, куда сейчас вернут чужую машину. */
  private banned(racer: Racer, def: RearDef): (at: Vec2) => boolean {
    const { main, def: road } = this.track;
    const points = this.racers.map((r) => r.returnPoint).filter((p) => p !== null);
    const size = def.kind === "oil" ? def.length / 2 : def.radius;
    const grid = main.length + Math.min(0, ...road.grid.map((slot) => slot.at)) - GRID_TAIL;
    return (at) => {
      const { progress } = locate(this.track, at.x, at.y);
      if (racer.race.lap === 0 && progress > grid) return true;
      if (this.rows.some((row) => Math.min(main.wrap(progress - row.at), main.wrap(row.at - progress)) < size + CRATE_HALF)) return true;
      return points.some((p) => hypot(p.x - at.x, p.y - at.y) < size + WIDEST);
    };
  }

  /** Полёт, взрывы и масло после шага физики. */
  update(dt: number, events: WorldEvent[]): void {
    this.rockets = this.rockets.filter((r) => this.fly(r, dt, events));
    this.traps = this.traps.filter((t) => this.watch(t, dt, events));
    for (const r of this.racers) this.soak(r);
  }

  /** Проверяется весь отрезок за такт до первого препятствия. false — ракеты больше нет. */
  private fly(rocket: Rocket, dt: number, events: WorldEvent[]): boolean {
    const { def } = rocket;
    const cause = rocket.seeker ? "interceptor" : "rocket";
    // Хозяин финишировал: его ракеты никому уже не вредят.
    if (rocket.owner.race.finish !== null) {
      events.push({ type: "blast", x: rocket.x, y: rocket.y, by: rocket.owner.id, cause, hit: false });
      return false;
    }
    this.guide(rocket, dt);
    const run = Math.min(def.speed * dt, rocket.left);
    const from = { x: rocket.x, y: rocket.y };
    const to = {
      x: from.x + sin(rocket.heading) * run,
      y: from.y + cos(rocket.heading) * run,
    };
    let at = firstWall(this.track, from, to);
    let victim: Racer | null = null;
    for (const racer of this.racers) {
      if (racer === rocket.owner || !racer.solid) continue;
      const t = enterCar(racer, from, to, def.radius);
      if (t !== null && (at === null || t < at)) {
        at = t;
        victim = racer;
      }
    }
    // Мина ловит чужую ракету с первого такта. Если она и кузов на пути одновременно, мина раньше.
    let mine: Trap | null = null;
    for (const trap of this.traps) {
      if (trap.def.kind !== "mine" || trap.owner === rocket.owner.id) continue;
      const t = enterCircle(trap, trap.def.catch, from, to);
      if (t !== null && (at === null || t < at || (t === at && !mine))) {
        at = t;
        mine = trap;
      }
    }

    rocket.px = from.x;
    rocket.py = from.y;
    rocket.x = to.x;
    rocket.y = to.y;
    rocket.left -= run;
    rocket.life -= dt;
    if (mine) {
      this.intercept(rocket, mine, cause, events);
      return false;
    }
    if (at === null && rocket.left > 1e-9 && rocket.life > 1e-9) return true;
    const t = at ?? 1;
    events.push({
      type: "blast",
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      by: rocket.owner.id,
      cause,
      hit: victim !== null,
    });
    if (victim) this.strike(rocket.owner.id, victim, cause, def.damage);
    return false;
  }

  /** Мина и ракета гасят друг друга: урона нет никому. */
  private intercept(rocket: Rocket, mine: Trap, cause: "rocket" | "interceptor", events: WorldEvent[]): void {
    this.traps = this.traps.filter((t) => t !== mine);
    const shooter = rocket.owner;
    events.push({ type: "intercept", x: mine.x, y: mine.y, by: mine.owner, of: shooter.id, cause });
    this.racers.find((r) => r.id === mine.owner)?.events.push({ type: "intercept", from: shooter.id });
    shooter.events.push({ type: "intercepted", by: mine.owner });
  }

  /** false — мина сработала. Масло и нетронутые мины лежат до конца гонки. */
  private watch(trap: Trap, dt: number, events: WorldEvent[]): boolean {
    const { def, owner } = trap;
    trap.age += dt;
    if (def.kind === "oil" || !armed(trap)) return true;
    const caught = this.racers.filter((r) => r.id !== owner && r.solid && inBlast(trap, def.radius, r.car));
    if (caught.length === 0) return true;
    events.push({ type: "blast", x: trap.x, y: trap.y, by: owner, cause: "mine", hit: true });
    for (const r of caught) this.strike(owner, r, "mine", def.damage);
    return false;
  }

  /**
   * Масло действует на каждом новом заезде: пока машина не выехала из всех
   * чужих пятен, соседние и наложенные считаются одним.
   */
  private soak(racer: Racer): void {
    if (racer.race.finish !== null) return;
    const patch = this.traps.find((t) => t.def.kind === "oil" && t.owner !== racer.id && wheelsInOil(t, t.def, racer.car, racer.def));
    const entered = patch !== undefined && !racer.wet;
    racer.wet = patch !== undefined;
    if (!entered || !racer.solid) return;
    const slipped = racer.slip(patch.def as OilDef);
    if (slipped) this.report(patch.owner, racer, { cause: "oil", damage: 0, ...slipped });
  }

  private strike(by: string, victim: Racer, cause: Cause, damage: number): void {
    const before = victim.fighter.armour;
    const result = victim.takeHit(damage);
    this.report(by, victim, { cause, result, damage: before - victim.fighter.armour, slowed: 0 });
  }

  private report(by: string, victim: Racer, impact: Impact): void {
    victim.events.push({ type: "hurt", by, ...impact });
    this.racers
      .find((r) => r.id === by)
      ?.events.push({ type: "scored", target: victim.id, ...impact });
  }

  /** Кого каждая машина видит на прицеле. Считается в конце такта. */
  aim(): void {
    for (const racer of this.racers) {
      racer.aim =
        racer.canFight ? pickTarget(this.track, racer, this.racers) : null;
      racer.mark = racer.solid && racer.fighter.item === "interceptor" ? pickMark(this.track, racer.car, racer, this.racers) : null;
    }
  }
}

/** Цель на прицеле и направление пуска, с которым ракета с ней встретится. */
export interface Aim {
  target: Racer;
  heading: number;
  /** Сколько метров до встречи. */
  distance: number;
  /** Сколько зарядов дроби попадёт. */
  pellets?: number;
}

/** Куда долетит каждый заряд дроби, если выстрелить сейчас: до машины, стены или предела дальности. */
export function pelletsOf(
  track: Track,
  shooter: Racer,
  def: ShotgunDef,
  racers: readonly Racer[],
): { end: Vec2; victim: Racer | null; distance: number }[] {
  const { x, y, heading } = shooter.car;
  const reach = def.range + shooter.def.length / 2;
  return Array.from({ length: def.pellets }, (_, i) => {
    const a = heading + def.spread * ((2 * i) / (def.pellets - 1) - 1);
    const to = { x: x + sin(a) * reach, y: y + cos(a) * reach };
    let at = firstWall(track, { x, y }, to) ?? 1;
    let victim: Racer | null = null;
    for (const racer of racers) {
      if (racer === shooter || !racer.solid) continue;
      const t = enterStill(racer, { x, y }, to, def.radius);
      if (t !== null && t < at) {
        at = t;
        victim = racer;
      }
    }
    return { end: { x: x + (to.x - x) * at, y: y + (to.y - y) * at }, victim, distance: at * reach };
  });
}

/** Для дроби доворота нет: на прицеле ближайшая машина, в которую попадёт хотя бы один заряд. */
function pickClose(track: Track, shooter: Racer, def: ShotgunDef, racers: readonly Racer[]): Aim | null {
  let best: Aim | null = null;
  const shots = pelletsOf(track, shooter, def, racers);
  for (const { victim, distance } of shots) {
    if (!victim || (best && distance >= best.distance)) continue;
    const pellets = shots.filter((s) => s.victim === victim).length;
    best = { target: victim, heading: shooter.car.heading, distance, pellets };
  }
  return best;
}

/**
 * Ближайшая цель, в которую передний модуль попадёт, если та не свернёт. Для
 * ракеты: встреча в пределах дальности, доворот в пределах конуса, стен на пути нет.
 */
export function pickTarget(track: Track, shooter: Racer, racers: readonly Racer[]): Aim | null {
  const { car } = shooter;
  const { front } = shooter.fighter.loadout;
  if (front.kind === "shotgun") return pickClose(track, shooter, front, racers);
  const { speed, range, assist } = front;
  let best: Aim | null = null;
  for (const target of racers) {
    if (target === shooter || !target.solid) continue;
    const dx = target.car.x - car.x;
    const dy = target.car.y - car.y;
    const { vx, vy } = target.car;
    // |d + v·t| = speed·t
    const a = speed * speed - vx * vx - vy * vy;
    const b = dx * vx + dy * vy;
    const t = (b + Math.sqrt(b * b + a * (dx * dx + dy * dy))) / a;
    const distance = speed * t;
    if (distance > range + shooter.def.length / 2) continue;
    if (best && distance >= best.distance) continue;
    const meet = { x: target.car.x + vx * t, y: target.car.y + vy * t };
    // Поправка на старте не больше assist, остальное прощает ширина кузова.
    const off = bearing(car, meet);
    if (Math.abs(off) > assist + atan2(target.def.width / 2, Math.max(1, distance))) continue;
    const heading = car.heading + clamp(off, -assist, assist);
    if (firstWall(track, car, target.car) !== null || firstWall(track, car, meet) !== null) continue;
    best = { target, heading, distance };
  }
  return best;
}

/** Насколько точка в стороне от направления взгляда, радианы. Плюс — справа. */
function bearing(from: Vec2 & { heading: number }, to: Vec2): number {
  const off = atan2(to.x - from.x, to.y - from.y) - from.heading;
  return atan2(sin(off), cos(off));
}

/**
 * Кого захватит перехватчик, который летит отсюда: ближайшая чужая машина в
 * конусе и на виду. Соседние ветки закрыты бортом, встречный участок отсеивает
 * направление дороги под целью.
 */
function pickMark(track: Track, from: Vec2 & { heading: number }, owner: Racer, racers: readonly Racer[]): Racer | null {
  const { reach, cone } = ITEMS.interceptor;
  let best: Racer | null = null;
  let near: number = reach;
  for (const target of racers) {
    if (target === owner || !target.solid) continue;
    const gap = hypot(target.car.x - from.x, target.car.y - from.y);
    if (gap >= near || Math.abs(bearing(from, target.car)) > cone) continue;
    const road = pathOf(track, target.location.path).at(target.location.s);
    if (road.tx * sin(from.heading) + road.ty * cos(from.heading) <= 0) continue;
    if (firstWall(track, from, target.car) !== null) continue;
    best = target;
    near = gap;
  }
  return best;
}

/**
 * Где отрезок from → to входит в кузов: доля 0–1 или null. Считается относительно
 * машины, которая за этот такт тоже сдвинулась.
 */
export const enterCar = (racer: Racer, from: Vec2, to: Vec2, radius: number): number | null =>
  enterBox(racer, racer.from, from, to, radius);

/** То же для мгновенного выстрела: машина стоит там, где она сейчас. */
const enterStill = (racer: Racer, from: Vec2, to: Vec2, radius: number): number | null =>
  enterBox(racer, racer.car, from, to, radius);

/** was — где середина машины была в начале отрезка. */
function enterBox({ car, def }: Racer, was: Vec2, from: Vec2, to: Vec2, radius: number): number | null {
  const fx = sin(car.heading);
  const fy = cos(car.heading);
  const local = (x: number, y: number) => [x * fy - y * fx, x * fx + y * fy];
  const [ax, ay] = local(from.x - was.x, from.y - was.y);
  const [bx, by] = local(to.x - car.x, to.y - car.y);
  let enter = 0;
  let leave = 1;
  for (const [a, b, half] of [
    [ax, bx, def.width / 2 + radius],
    [ay, by, def.length / 2 + radius],
  ]) {
    const d = b - a;
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(a) > half) return null;
      continue;
    }
    const t1 = (-half - a) / d;
    const t2 = (half - a) / d;
    enter = Math.max(enter, Math.min(t1, t2));
    leave = Math.min(leave, Math.max(t1, t2));
  }
  return enter <= leave ? enter : null;
}
