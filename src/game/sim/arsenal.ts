import { ITEMS } from "../content/items";
import type { RocketDef, ShotgunDef } from "../content/weapons";
import { clamp } from "./car";
import { atan2, cos, hypot, sin } from "./math";
import type { Racer } from "./racer";
import type { Vec2 } from "./spline";
import { list, type StateIO } from "./state";
import { firstWall, locate, type Track } from "./track";
import { armed, inBlast, layTrap, type Trap, wheelsInOil } from "./traps";
import type { Cause, Commands, Impact, ModuleSlot, WorldEvent } from "./types";

/** Ракета в полёте: обычная из переднего модуля или перехватчик. */
export interface Rocket {
  id: number;
  def: Pick<RocketDef, "damage" | "speed" | "radius">;
  owner: Racer;
  x: number;
  y: number;
  /** Положение на прошлом такте: рендер интерполирует между ними. */
  px: number;
  py: number;
  /** Направление полёта, радианы. У обычной ракеты не меняется. */
  heading: number;
  /** За кем летит перехватчик. */
  homing: Racer | null;
  /** Сколько метров ещё пролетит. */
  left: number;
}

/** Зазор между задним бампером и ловушкой, метры. */
const DROP_GAP = 0.3;

/**
 * Всё оружие заезда: ракеты в полёте и ловушки на дороге.
 * Порядок внутри такта задаёт Simulation: команды → физика → попадания.
 */
export class Arsenal {
  rockets: Rocket[] = [];
  traps: Trap[] = [];
  private readonly track: Track;
  private readonly racers: readonly Racer[];
  private nextId = 1;

  constructor(track: Track, racers: readonly Racer[]) {
    this.track = track;
    this.racers = racers;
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
      const homing = io.flag(r ? r.homing !== null : false) ? ownerOf(r?.homing?.id) : null;
      const def = homing ? ITEMS.interceptor : (owner.fighter.loadout.front as RocketDef);
      return r ?? { id, def, owner, x, y, px: x, py: y, heading, homing, left };
    });
    this.traps = list(io, this.traps, (t) => {
      const owner = ownerOf(t?.owner);
      const id = io.int(t?.id ?? 0);
      const x = io.num(t?.x ?? 0);
      const y = io.num(t?.y ?? 0);
      const heading = io.num(t?.heading ?? 0);
      const halfWidth = io.num(t?.halfWidth ?? 0);
      const age = io.num(t?.age ?? 0);
      const met = io.int(t?.met ?? 0);
      const def = owner.fighter.loadout.rear;
      return t ?? { id, def, owner: owner.id, x, y, heading, location: locate(this.track, x, y), halfWidth, age, met };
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
      if (commands[i].trap && this.spend(racer, "rear")) this.drop(racer, events);
      if (commands[i].boost) this.useItem(racer, events);
    });
  }

  private spend(racer: Racer, slot: ModuleSlot): boolean {
    if (racer.race.finish !== null) return false;
    const reason = racer.canFight ? racer.fighter.denial(slot) : "locked";
    if (reason) {
      racer.events.push({ type: "denied", slot, reason });
      return false;
    }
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
    if (item === "emp") this.jam(racer);
    if (item === "interceptor") this.release(racer, ITEMS.interceptor, racer.car.heading, racer.mark);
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
    this.release(racer, def, racer.aim ? racer.aim.heading : car.heading, null);
    events.push({ type: "launch", x: car.x, y: car.y, by: racer.id });
  }

  /** Ракета начинает путь от середины машины: цель вплотную к бамперу тоже считается. */
  private release(racer: Racer, def: Rocket["def"] & { range: number }, heading: number, homing: Racer | null): void {
    const { x, y } = racer.car;
    this.rockets.push({ id: this.nextId++, def, owner: racer, x, y, px: x, py: y, heading, homing, left: def.range + racer.def.length / 2 });
  }

  /** Перехватчик доворачивает за целью, но не быстрее своего предела. Цель выбыла — летит прямо. */
  private guide(rocket: Rocket, dt: number): void {
    const { homing } = rocket;
    if (!homing || !homing.solid) return;
    const { turn } = ITEMS.interceptor;
    const off = atan2(homing.car.x - rocket.x, homing.car.y - rocket.y) - rocket.heading;
    rocket.heading += clamp(atan2(sin(off), cos(off)), -turn * dt, turn * dt);
  }

  private drop(racer: Racer, events: WorldEvent[]): void {
    const { car, id } = racer;
    const def = racer.fighter.loadout.rear;
    const own = def.kind === "oil" ? def.length / 2 : 0.6;
    const back = racer.def.length / 2 + own + DROP_GAP;
    if (def.kind === "mine") {
      const mines = this.traps.filter((t) => t.owner === id && t.def.kind === "mine");
      if (mines.length >= def.limit) this.remove([mines[0]]);
    }
    const { trap, removed } = layTrap(this.track, this.traps, {
      id: this.nextId++,
      def,
      owner: id,
      carWidth: racer.def.width,
      x: car.x - sin(car.heading) * back,
      y: car.y - cos(car.heading) * back,
    });
    this.remove(removed);
    this.traps.push(trap);
    events.push({ type: "drop", x: trap.x, y: trap.y, by: id, trap: def.kind });
  }

  private remove(gone: readonly Trap[]): void {
    if (gone.length > 0) this.traps = this.traps.filter((t) => !gone.includes(t));
  }

  /** Полёт, взрывы и масло после шага физики. */
  update(dt: number, events: WorldEvent[]): void {
    this.rockets = this.rockets.filter((r) => this.fly(r, dt, events));
    this.traps = this.traps.filter((t) => this.watch(t, dt, events));
  }

  /** Проверяется весь отрезок за такт до первого препятствия. false — ракеты больше нет. */
  private fly(rocket: Rocket, dt: number, events: WorldEvent[]): boolean {
    const { def } = rocket;
    const cause = rocket.homing ? "interceptor" : "rocket";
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

    rocket.px = from.x;
    rocket.py = from.y;
    rocket.x = to.x;
    rocket.y = to.y;
    rocket.left -= run;
    if (at === null && rocket.left > 1e-9) return true;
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

  /** false — ловушка исчезла: сработала или кончилось время. */
  private watch(trap: Trap, dt: number, events: WorldEvent[]): boolean {
    const { def, owner } = trap;
    trap.age += dt;
    if (trap.age >= def.life) return false;
    if (!armed(trap)) return true;
    const targets = this.racers.filter((r) => r.id !== owner && r.solid);
    if (def.kind === "oil") {
      for (const r of targets) {
        const bit = 1 << this.racers.indexOf(r);
        if (trap.met & bit || !wheelsInOil(trap, def, r.car, r.def)) continue;
        trap.met |= bit;
        const slipped = r.slip(def);
        if (slipped) this.report(owner, r, { cause: "oil", damage: 0, ...slipped });
      }
      return true;
    }
    const caught = targets.filter((r) => inBlast(trap, def.radius, r.car));
    if (caught.length === 0) return true;
    events.push({ type: "blast", x: trap.x, y: trap.y, by: owner, cause: "mine", hit: true });
    for (const r of caught) this.strike(owner, r, "mine", def.damage);
    return false;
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
      racer.mark = racer.solid && racer.fighter.item === "interceptor" ? pickMark(this.track, racer, this.racers) : null;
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
    const heading = atan2(meet.x - car.x, meet.y - car.y);
    const turn = heading - car.heading;
    if (Math.abs(atan2(sin(turn), cos(turn))) > assist) continue;
    if (firstWall(track, car, target.car) !== null || firstWall(track, car, meet) !== null) continue;
    best = { target, heading, distance };
  }
  return best;
}

/** Кого захватит перехватчик: ближайшая машина в конусе и на виду. */
function pickMark(track: Track, shooter: Racer, racers: readonly Racer[]): Racer | null {
  const { car } = shooter;
  const { reach, cone } = ITEMS.interceptor;
  let best: Racer | null = null;
  let near: number = reach;
  for (const target of racers) {
    if (target === shooter || !target.solid) continue;
    const dx = target.car.x - car.x;
    const dy = target.car.y - car.y;
    const gap = hypot(dx, dy);
    const turn = atan2(dx, dy) - car.heading;
    if (gap >= near || Math.abs(atan2(sin(turn), cos(turn))) > cone) continue;
    if (firstWall(track, car, target.car) !== null) continue;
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
