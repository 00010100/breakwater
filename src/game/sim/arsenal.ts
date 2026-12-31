import { CRATE_HALF, ITEMS } from "../content/items";
import { WIDEST } from "../content/cars";
import type { Drag, OilDef, RearDef, RocketDef, ShotgunDef } from "../content/weapons";
import { clamp } from "./car";
import { enterCar, enterCircle, reachPatch, reachPoint } from "./contact";
import { type Crates, lot, SKID, type Touch } from "./crates";
import { atan2, cos, hypot, sin } from "./math";
import type { Racer, Struck } from "./racer";
import { AIM_CLIMB, climbTo, meets, REACH, type Vec3 } from "./relief";
import type { Vec2 } from "./spline";
import { list, type StateIO } from "./state";
import { firstDeck, firstWall, groundAt, locate, pathOf, type Placed, sees, type Track } from "./track";
import { headingOf, layTrap, patchOf, type Trap, trapAt, turnOf } from "./traps";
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
  /** Высота над уровнем трассы и насколько ракета поднимается за метр полёта. */
  z: number;
  pz: number;
  climb: number;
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

/** Разряд ЭМИ, который уже включили, но он ещё не ударил. */
export interface Charge {
  owner: Racer;
  /** Через сколько тактов ударит. */
  left: number;
}

/** Путь ракеты за этот такт. */
interface Flight {
  rocket: Rocket;
  from: Required<Vec3>;
  to: Required<Vec3>;
}

/** Что с чем встретилось за такт. t — в какой его доле. */
type Contact = { t: number } & (
  | { kind: "caught"; flight: Flight; trap: Trap }
  | { kind: "wall"; flight: Flight }
  | { kind: "car"; flight: Flight; racer: Racer }
  | { kind: "tread"; racer: Racer; trap: Trap }
  | { kind: "crate"; touch: Touch }
);
/**
 * Что раньше, если миг один и тот же: мина сначала гасит ракету, потом машину,
 * а ящик ракета берёт, только если перед ним ничего не было.
 */
const ORDER = { caught: 0, wall: 1, car: 2, tread: 3, crate: 4 } as const;

/** Шины занимают такую долю ширины кузова: по ним считается заезд в масло. */
const TYRES = 0.94;
/** Ближе этого к точке возврата ловушек не ставят, метры. */
const RETURN_CLEAR = 6;
/** Решётка кончается за последней машиной, метры. */
const GRID_TAIL = 6;
/** Тактов в секунде. */
const TICKS = 60;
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
  /** Разряды ЭМИ, о которых соперники уже предупреждены. */
  charges: Charge[] = [];
  private readonly track: Track;
  private readonly racers: readonly Racer[];
  /** Ящики: ракета может взять их на лету, а ловушек внутри рядов не бывает. */
  private readonly crates: Crates;
  private readonly seed: number;
  private nextId = 1;

  constructor(track: Track, racers: readonly Racer[], crates: Crates, seed: number) {
    this.track = track;
    this.racers = racers;
    this.crates = crates;
    this.seed = seed;
    for (const r of racers) r.free = (at) => !this.traps.some((t) => t.owner !== r.id && hypot(t.x - at.x, t.y - at.y) < RETURN_CLEAR && meets(t, at, REACH.level));
  }

  /** Что летит и лежит. Оружие хозяина известно заранее, в снимке его нет. */
  sync(io: StateIO): void {
    const { track } = this;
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
      const z = track.relief ? io.num(r?.z ?? 0) : 0;
      const climb = track.relief ? io.num(r?.climb ?? 0) : 0;
      const heading = io.num(r?.heading ?? 0);
      const left = io.num(r?.left ?? 0);
      const life = io.num(r?.life ?? 0);
      const seeker = io.flag(r?.seeker ?? false);
      const homing = io.flag(r ? r.homing !== null : false) ? ownerOf(r?.homing?.id) : null;
      const def = seeker ? ITEMS.interceptor : (owner.fighter.loadout.front as RocketDef);
      return r ?? { id, def, owner, x, y, px: x, py: y, z, pz: z, climb, heading, seeker, homing, left, life };
    });
    // Ловушек к концу гонки много: пишем только то, чего не вывести из места и хозяина.
    const known = new Map(this.traps.map((t) => [t.id, t]));
    this.traps = list(io, this.traps, (t) => {
      const owner = ownerOf(t?.owner);
      const id = io.int(t?.id ?? 0);
      const x = io.num(t?.x ?? 0);
      const y = io.num(t?.y ?? 0);
      const z = track.relief ? io.num(t?.z ?? 0) : 0;
      const heading = headingOf(io.int(turnOf(t?.heading ?? 0)));
      const age = io.int(Math.min(AGE_LIMIT, Math.round((t?.age ?? 0) / AGE_STEP))) * AGE_STEP;
      if (t) return t;
      const old = known.get(id);
      if (old && old.owner === owner.id && old.x === x && old.y === y) return { ...old, age };
      return trapAt(this.track, { id, def: owner.fighter.loadout.rear, owner: owner.id, x, y, z, heading, age });
    });
    this.charges = list(io, this.charges, (c) => ({ owner: ownerOf(c?.owner.id), left: io.int(c?.left ?? 0) }));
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
    const reason = !racer.canFight ? "locked" : slot === "rear" && racer.flying ? "air" : racer.fighter.denial(slot);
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
    const { x, y, z } = racer.car;
    const item = racer.fighter.useItem(racer.events);
    events.push({ type: "use", x, y, z, by: racer.id, item });
    if (item === "impulse") this.sweep(racer, events);
    if (item === "frenzy") racer.spur();
    if (item === "emp") this.charges.push({ owner: racer, left: Math.round(ITEMS.emp.warn * TICKS) });
    if (item === "interceptor") this.release(racer, ITEMS.interceptor, racer.car.heading, racer.pitch, true);
  }

  /** Выбросить предмет: цель и заряд не нужны, на дорогу ничего не падает. Пустой слот — ничего и не случилось. */
  private dump({ race, fighter, events }: Racer): void {
    if (race.finish !== null || fighter.item === null) return;
    events.push({ type: "dumped", item: fighter.item });
    fighter.item = null;
  }

  /** Ударная волна: тормозит и сносит вбок всех, кого видно отсюда, и сбивает чужие ракеты. */
  private sweep(racer: Racer, events: WorldEvent[]): void {
    const { radius, full } = ITEMS.impulse;
    const { car } = racer;
    const gapTo = ({ x, y }: Vec2) => hypot(x - car.x, y - car.y);
    // Сквозь мост и через гребень волна не проходит.
    const reaches = (at: Placed) => gapTo(at) <= radius && sees(this.track, racer.placed, at);
    for (const victim of this.racers) {
      if (victim === racer || !victim.solid || !reaches(victim.placed)) continue;
      const share = Math.min(1, (radius - gapTo(victim.car)) / (radius - full));
      this.report(racer.id, victim, { cause: "impulse", damage: 0, ...victim.gust(car, share) });
    }
    this.rockets = this.rockets.filter((rocket) => {
      if (rocket.owner === racer || !reaches(rocket)) return true;
      events.push({ type: "swat", x: rocket.x, y: rocket.y, z: rocket.z, by: racer.id, of: rocket.owner.id });
      racer.events.push({ type: "swatted", from: rocket.owner.id });
      return false;
    });
  }

  /**
   * ЭМИ бьёт по всем соперникам на трассе. Кто закрыт, решается по одному снимку:
   * два разряда в один такт друг друга не отменяют и не складываются.
   */
  private discharge(events: WorldEvent[]): void {
    for (const c of this.charges) c.left -= 1;
    // Хозяин успел финишировать: его разряд никому уже не вредит.
    const fired = this.charges.filter((c) => c.left <= 0 && c.owner.race.finish === null);
    this.charges = this.charges.filter((c) => c.left > 0 && c.owner.race.finish === null);
    if (fired.length === 0) return;
    const cover = new Map(this.racers.map(({ id, fighter }) => [id, fighter.grounded > 0 ? "immune" : fighter.cover]));
    const slowed = new Map<string, number>();
    for (const { owner } of fired) {
      const rivals = this.racers.filter((r) => r !== owner && r.race.finish === null);
      let hits = 0;
      for (const victim of rivals) {
        if (victim.ghost) continue;
        const result = cover.get(victim.id) ?? "hit";
        if (result === "hit") hits += 1;
        if (!slowed.has(victim.id)) {
          if (result === "blocked") victim.fighter.guard();
          if (result !== "immune") victim.fighter.grounded = ITEMS.emp.immune;
          slowed.set(victim.id, result === "hit" ? victim.shock() : 0);
        }
        this.report(owner.id, victim, { cause: "emp", result, damage: 0, slowed: slowed.get(victim.id)! });
      }
      events.push({ type: "discharge", x: owner.car.x, y: owner.car.y, z: owner.car.z, by: owner.id });
      owner.events.push({ type: "discharged", hits, of: rivals.length });
    }
  }

  /** Дробь долетает в тот же миг. Сколько бы зарядов ни попало, удар по цели один. */
  private shoot(racer: Racer, def: ShotgunDef, events: WorldEvent[]): void {
    const { x, y, z, heading } = racer.car;
    const shots = pelletsOf(this.track, racer, def, this.racers);
    events.push({ type: "shot", x, y, z, heading, by: racer.id, ends: shots.map((s) => ({ ...s.end, hit: s.victim !== null })) });
    for (const victim of new Set(shots.map((s) => s.victim))) {
      if (!victim) continue;
      const hits = shots.filter((s) => s.victim === victim).length;
      this.strike(racer.id, victim, "shotgun", def.damage * hits);
    }
  }

  private launch(racer: Racer, def: RocketDef, events: WorldEvent[]): void {
    const { car, aim, prize } = racer;
    // Ящик лежит прямо на линии огня и ближе машины: ракету к дальней цели не уводит.
    const straight = !aim || (prize !== null && prize.distance < aim.distance);
    this.release(racer, def, straight ? car.heading : aim.heading, straight ? (prize?.climb ?? racer.pitch) : aim.climb, false);
    events.push({ type: "launch", x: car.x, y: car.y, z: car.z, by: racer.id });
  }

  /** Ракета начинает путь от середины машины: цель вплотную к бамперу тоже считается. Цель для пуска не нужна. */
  private release(racer: Racer, def: Rocket["def"], heading: number, climb: number, seeker: boolean): void {
    const { x, y, z } = racer.car;
    const left = def.range + racer.def.length / 2;
    this.rockets.push({ id: this.nextId++, def, owner: racer, x, y, px: x, py: y, z, pz: z, climb, heading, seeker, homing: null, left, life: def.life });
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
    if (!rocket.homing) return;
    const { car } = rocket.homing;
    rocket.heading += clamp(bearing(rocket, car), -turn * dt, turn * dt);
    const climb = climbTo(rocket, car, hypot(car.x - rocket.x, car.y - rocket.y));
    rocket.climb += clamp(climb - rocket.climb, -turn * dt, turn * dt);
  }

  private holds(rocket: Rocket, target: Racer, cone: number): boolean {
    return target.solid && Math.abs(bearing(rocket, target.car)) <= cone && sees(this.track, rocket, target.car);
  }

  /** Сначала место, потом заряд: за отказ ничего не списывается. */
  private drop(racer: Racer, events: WorldEvent[]): void {
    if (!this.ready(racer, "rear")) return;
    const def = racer.fighter.loadout.rear;
    const trap = layTrap(this.track, this.traps, racer, { id: this.nextId, def, owner: racer.id }, this.banned(racer, def));
    if (trap === "room") {
      racer.events.push({ type: "denied", slot: "rear", reason: "room" });
      return;
    }
    this.nextId += 1;
    racer.fighter.spend("rear");
    this.traps.push(trap);
    events.push({ type: "drop", x: trap.x, y: trap.y, z: trap.z, by: racer.id, trap: def.kind });
  }

  /** Где ловушке не место: на решётке, пока с неё не уехали, внутри ряда ящиков, там, куда сейчас вернут чужую машину, и там, где приземляются после прыжка. */
  private banned(racer: Racer, def: RearDef): (at: Vec3) => boolean {
    const { main, def: road } = this.track;
    const points = this.racers.map((r) => r.returnPoint).filter((p) => p !== null);
    const size = def.kind === "oil" ? def.length / 2 : def.radius;
    const grid = main.length + Math.min(0, ...road.grid.map((slot) => slot.at)) - GRID_TAIL;
    return (at) => {
      const { progress, path, s } = locate(this.track, at.x, at.y, at.z);
      if (racer.race.lap === 0 && progress > grid) return true;
      if (road.jumps?.some((j) => j.path === path && s > j.lip && s < j.to)) return true;
      if (this.crates.rows.some((row) => Math.min(main.wrap(progress - row.at), main.wrap(row.at - progress)) < size + CRATE_HALF)) return true;
      return points.some((p) => hypot(p.x - at.x, p.y - at.y) < size + WIDEST && meets(p, at, REACH.level));
    };
  }

  /**
   * Полёт, взрывы, ящики и масло после шага физики. Всё, что встретилось за
   * такт, разбирается по порядку внутри него: кто раньше коснулся, тот и первый.
   */
  update(dt: number, events: WorldEvent[]): void {
    this.discharge(events);
    for (const t of this.traps) t.age += dt;
    const flights = this.rockets.map((r) => this.fly(r, dt, events)).filter((f) => f !== null);
    const contacts: Contact[] = [
      ...flights.flatMap((f) => this.meets(f)),
      ...this.treads(),
      ...this.crates.bodies().map((touch): Contact => ({ kind: "crate", t: touch.t, touch })),
    ];
    const spent = this.resolve(contacts, events);
    this.rockets = flights.map((f) => f.rocket).filter((rocket) => {
      if (spent.has(rocket)) return false;
      if (rocket.left > 1e-9 && rocket.life > 1e-9) return true;
      events.push({ type: "blast", x: rocket.x, y: rocket.y, z: rocket.z, by: rocket.owner.id, cause: causeOf(rocket), hit: false });
      return false;
    });
    for (const r of this.racers) this.soak(r);
  }

  /** Сдвинуть ракету на такт. null — её больше нет: хозяин финишировал, и никому она уже не вредит. */
  private fly(rocket: Rocket, dt: number, events: WorldEvent[]): Flight | null {
    if (rocket.owner.race.finish !== null) {
      events.push({ type: "blast", x: rocket.x, y: rocket.y, z: rocket.z, by: rocket.owner.id, cause: causeOf(rocket), hit: false });
      return null;
    }
    this.guide(rocket, dt);
    const run = Math.min(rocket.def.speed * dt, rocket.left);
    const from = { x: rocket.x, y: rocket.y, z: rocket.z };
    const to = { x: from.x + sin(rocket.heading) * run, y: from.y + cos(rocket.heading) * run, z: from.z + rocket.climb * run };
    if (this.track.relief) this.skim(rocket, to);
    rocket.pz = from.z;
    rocket.z = to.z;
    rocket.px = from.x;
    rocket.py = from.y;
    rocket.x = to.x;
    rocket.y = to.y;
    rocket.left -= run;
    rocket.life -= dt;
    return { rocket, from, to };
  }

  /**
   * Ракета летит прямо и дорогу не огибает: с гребня она уходит в воздух. Но в
   * подъём не врезается, а скользит над ним.
   */
  private skim(rocket: Rocket, to: Required<Vec3>): void {
    const at = locate(this.track, to.x, to.y, to.z);
    const { z, slope } = groundAt(this.track, at);
    if (to.z >= z || z - to.z > REACH.level[1]) return;
    const { tx, ty } = pathOf(this.track, at.path).at(at.s);
    to.z = z;
    rocket.climb = Math.max(rocket.climb, slope * (tx * sin(rocket.heading) + ty * cos(rocket.heading)));
  }

  /** Всё, что ракета могла задеть на своём отрезке. */
  private meets(flight: Flight): Contact[] {
    const { rocket, from, to } = flight;
    const { def, owner } = rocket;
    const out: Contact[] = [];
    const wall = firstWall(this.track, from, to) ?? firstDeck(this.track, from, to);
    if (wall !== null) out.push({ kind: "wall", t: wall, flight });
    for (const racer of this.racers) {
      if (racer === owner || !racer.solid || !meets(to, racer.car, REACH.shot)) continue;
      const t = enterCar(racer, from, to, def.radius);
      if (t !== null) out.push({ kind: "car", t, flight, racer });
    }
    // Мина ловит чужую ракету с первого такта.
    for (const trap of this.traps) {
      if (trap.def.kind !== "mine" || trap.owner === owner.id || !meets(to, trap, REACH.shot)) continue;
      const t = enterCircle(trap, trap.def.catch, from, to);
      if (t !== null) out.push({ kind: "caught", t, flight, trap });
    }
    for (const touch of this.crates.shots(rocket, from, to)) out.push({ kind: "crate", t: touch.t, touch });
    return out;
  }

  /** Кто наехал на чужую мину. Машина уже была над ней — это тоже наезд, в первый же миг. */
  private treads(): Contact[] {
    const out: Contact[] = [];
    for (const trap of this.traps) {
      if (trap.def.kind !== "mine") continue;
      for (const racer of this.racers) {
        if (racer.id === trap.owner || !racer.solid || !meets(racer.car, trap, REACH.mine)) continue;
        const t = reachPoint(racer, trap, trap.def.radius);
        if (t !== null) out.push({ kind: "tread", t, racer, trap });
      }
    }
    return out;
  }

  /** Разобрать встречи по времени. Возвращает ракеты, которые своё отлетали. */
  private resolve(contacts: Contact[], events: WorldEvent[]): Set<Rocket> {
    contacts.sort((a, b) => a.t - b.t || ORDER[a.kind] - ORDER[b.kind]);
    const spent = new Set<Rocket>();
    const blown = new Set<Trap>();
    contacts.forEach((c, i) => {
      if (c.kind === "crate") {
        // Все касания ящиков в этот же миг. Кому не достался один ящик, тот может взять соседний.
        const same = contacts.slice(i).flatMap((q) => (q.kind === "crate" && q.t === c.t ? [q.touch] : []));
        for (;;) {
          const live = same.filter((q) => this.crates.open(q) && !(q.rocket && spent.has(q.rocket)));
          if (live.length === 0) return;
          const { rocket } = this.crates.award(live);
          if (rocket) spent.add(rocket);
        }
      }
      if (c.kind === "tread") {
        if (blown.has(c.trap)) return;
        blown.add(c.trap);
        const { def, owner, x, y, z } = c.trap;
        events.push({ type: "blast", x, y, z, by: owner, cause: "mine", hit: true });
        for (const q of contacts) {
          if (q.kind !== "tread" || q.trap !== c.trap || q.t !== c.t || def.kind !== "mine") continue;
          this.strike(owner, q.racer, "mine", def.damage, def.drag);
        }
        return;
      }
      const { rocket, from, to } = c.flight;
      if (spent.has(rocket) || (c.kind === "caught" && blown.has(c.trap))) return;
      spent.add(rocket);
      if (c.kind === "caught") {
        blown.add(c.trap);
        return this.intercept(rocket, c.trap, events);
      }
      const [x, y, z] = [from.x + (to.x - from.x) * c.t, from.y + (to.y - from.y) * c.t, from.z + (to.z - from.z) * c.t];
      events.push({ type: "blast", x, y, z, by: rocket.owner.id, cause: causeOf(rocket), hit: c.kind === "car", ...(c.kind === "wall" && { wall: true }) });
      if (c.kind === "car") this.strike(rocket.owner.id, c.racer, causeOf(rocket), rocket.def.damage);
    });
    if (blown.size > 0) this.traps = this.traps.filter((t) => !blown.has(t));
    return spent;
  }

  /** Мина и ракета гасят друг друга: урона нет никому. */
  private intercept(rocket: Rocket, mine: Trap, events: WorldEvent[]): void {
    const shooter = rocket.owner;
    events.push({ type: "intercept", x: mine.x, y: mine.y, z: mine.z, by: mine.owner, of: shooter.id, cause: causeOf(rocket) });
    this.racers.find((r) => r.id === mine.owner)?.events.push({ type: "intercept", from: shooter.id });
    shooter.events.push({ type: "intercepted", by: mine.owner });
  }

  /**
   * Масло действует на каждом новом заезде: пока машина не выехала из всех
   * чужих пятен, соседние и наложенные считаются одним.
   */
  private soak(racer: Racer): void {
    if (racer.race.finish !== null) return;
    const patch = racer.flying ? undefined : this.traps.find((t) => t.def.kind === "oil" && t.owner !== racer.id && meets(t, racer.car, REACH.level) && reachPatch(racer, patchOf(t, t.def), racer.def.width * TYRES) !== null);
    const entered = patch !== undefined && !racer.wet;
    racer.wet = patch !== undefined;
    if (!entered || !racer.solid) return;
    const { car, race, id } = racer;
    const aside = (car.x - patch.x) * cos(car.heading) - (car.y - patch.y) * sin(car.heading);
    const chance = lot(this.seed, SKID, patch.id, race.lap, this.racers.findIndex((r) => r.id === id));
    const slipped = racer.slip(patch.def as OilDef, aside, chance);
    if (slipped) this.report(patch.owner, racer, { cause: "oil", damage: 0, ...slipped });
  }

  private strike(by: string, victim: Racer, cause: Cause, damage: number, drag?: Drag): void {
    const before = victim.fighter.armour;
    const struck: Struck = victim.takeHit(damage, drag);
    this.report(by, victim, { cause, ...struck, damage: before - victim.fighter.armour });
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
      racer.prize = this.crates.prizeFor(racer);
      racer.mark = racer.solid && racer.fighter.item === "interceptor" ? pickMark(this.track, racer.car, racer, this.racers) : null;
    }
  }
}

const causeOf = ({ seeker }: Rocket): "interceptor" | "rocket" => (seeker ? "interceptor" : "rocket");

/** Цель на прицеле и направление пуска, с которым ракета с ней встретится. */
export interface Aim {
  target: Racer;
  heading: number;
  /** Сколько метров до встречи. */
  distance: number;
  /** Наклон пуска, метры на метр. */
  climb: number;
  /** Сколько зарядов дроби попадёт. */
  pellets?: number;
}

/** Куда долетит каждый заряд дроби, если выстрелить сейчас: до машины, стены или предела дальности. */
export function pelletsOf(
  track: Track,
  shooter: Racer,
  def: ShotgunDef,
  racers: readonly Racer[],
): { end: Vec3; victim: Racer | null; distance: number }[] {
  const { pitch } = shooter;
  const { x, y, z, heading } = shooter.car;
  const reach = def.range + shooter.def.length / 2;
  return Array.from({ length: def.pellets }, (_, i) => {
    const a = heading + def.spread * ((2 * i) / (def.pellets - 1) - 1);
    const to = { x: x + sin(a) * reach, y: y + cos(a) * reach, z: z + pitch * reach };
    let at = firstWall(track, shooter.car, to) ?? 1;
    let victim: Racer | null = null;
    for (const racer of racers) {
      if (racer === shooter || !racer.solid) continue;
      const t = enterCar(racer, { x, y }, to, def.radius, true);
      if (t !== null && t < at && Math.abs(climbTo(shooter.car, racer.car, t * reach) - pitch) <= AIM_CLIMB && firstDeck(track, shooter.car, racer.car) === null) {
        at = t;
        victim = racer;
      }
    }
    return { end: { x: x + (to.x - x) * at, y: y + (to.y - y) * at, z: victim ? victim.car.z : z + (to.z - z) * at }, victim, distance: at * reach };
  });
}

/** Для дроби доворота нет: на прицеле ближайшая машина, в которую попадёт хотя бы один заряд. */
function pickClose(track: Track, shooter: Racer, def: ShotgunDef, racers: readonly Racer[]): Aim | null {
  let best: Aim | null = null;
  const shots = pelletsOf(track, shooter, def, racers);
  for (const { victim, distance } of shots) {
    if (!victim || (best && distance >= best.distance)) continue;
    const pellets = shots.filter((s) => s.victim === victim).length;
    best = { target: victim, heading: shooter.car.heading, distance, climb: shooter.pitch, pellets };
  }
  return best;
}

/**
 * Ближайшая цель, в которую передний модуль попадёт, если та не свернёт. Для
 * ракеты: встреча в пределах дальности, доворот в пределах конуса, стен на пути нет.
 */
export function pickTarget(track: Track, shooter: Racer, racers: readonly Racer[]): Aim | null {
  const { car, pitch } = shooter;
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
    const meet = { x: target.car.x + vx * t, y: target.car.y + vy * t, z: target.car.z + target.car.vz * t };
    const climb = climbTo(car, meet, distance);
    if (Math.abs(climb - pitch) > AIM_CLIMB) continue;
    // Поправка на старте не больше assist, остальное прощает ширина кузова.
    const off = bearing(car, meet);
    if (Math.abs(off) > assist + atan2(target.def.width / 2, Math.max(1, distance))) continue;
    const heading = car.heading + clamp(off, -assist, assist);
    if (!sees(track, shooter.placed, target.placed) || firstWall(track, car, meet) !== null) continue;
    best = { target, heading, distance, climb };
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
function pickMark(track: Track, from: Vec3 & { heading: number }, owner: Racer, racers: readonly Racer[]): Racer | null {
  const { reach, cone } = ITEMS.interceptor;
  let best: Racer | null = null;
  let near: number = reach;
  for (const target of racers) {
    if (target === owner || !target.solid) continue;
    const gap = hypot(target.car.x - from.x, target.car.y - from.y);
    if (gap >= near || Math.abs(bearing(from, target.car)) > cone) continue;
    const road = pathOf(track, target.location.path).at(target.location.s);
    if (road.tx * sin(from.heading) + road.ty * cos(from.heading) <= 0) continue;
    if (!sees(track, from, target.car)) continue;
    best = target;
    near = gap;
  }
  return best;
}
