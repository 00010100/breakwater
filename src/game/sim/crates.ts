import { dropFor, isBoost, type Opener, RESPAWN_SECONDS, rowFor } from "../content/drops";
import { CRATE_HALF } from "../content/items";
import type { Rocket } from "./arsenal";
import { enterCar, enterCircle } from "./contact";
import { cos, hypot, sin } from "./math";
import type { Racer } from "./racer";
import { AIM_CLIMB, climbTo, meets, REACH, type Vec3 } from "./relief";
import { gapNow } from "./standings";
import type { StateIO } from "./state";
import { sees, type Track } from "./track";
import type { WorldEvent } from "./types";

/** Ящик на своём месте в ряду. Один на всех: кто коснулся первым, тот и взял. */
export interface Crate extends Vec3 {
  z: number;
  offset: number;
  /** Через сколько тактов появится снова. 0 — стоит на дороге. */
  wait: number;
  /** Который это ящик на этом месте с начала гонки, с 0. */
  turn: number;
}

/** Ряд ящиков во время гонки. */
export interface CrateLine {
  id: string;
  /** Который это ряд на трассе и метры главного пути. */
  index: number;
  at: number;
  /** Длина круга и сколько раз ряд проезжают за гонку. */
  every: number;
  passes: number;
  crates: Crate[];
}

/** Ящик, который машина заберёт, если выстрелит прямо сейчас. */
export interface Prize {
  crate: Crate;
  /** Сколько метров до него от середины машины. */
  distance: number;
  /** Наклон, с которым ракета в него попадёт. */
  climb: number;
}

/** Который это проезд ряда, с 1: тот, на котором машина сейчас, или следующий впереди неё. */
const passAt = ({ at, every }: CrateLine, distance: number): number => Math.round((distance - at) / every) + 1;
const passAhead = ({ at, every }: CrateLine, distance: number): number => Math.max(1, Math.ceil((distance - at) / every) + 1);

/** Из ряда на этом проезде машина ещё не брала, и такой проезд в гонке есть. */
const opens = ({ race }: Racer, line: CrateLine, pass: number): boolean =>
  race.finish === null && race.lap > 0 && pass <= line.passes && race.taken[line.index] < pass;

/** Даст ли ряд машине предмет, когда она до него доедет или попадёт в него ракетой. */
export const openAhead = (racer: Racer, line: CrateLine): boolean => opens(racer, line, passAhead(line, racer.distance));

const RESPAWN_TICKS = RESPAWN_SECONDS * 60;
/** Ящик не появится, пока машина ближе этого к его стенке, метры. */
const CLEAR = 0.3;
/** Что решает жребий: кому достался ящик, что в нём и куда уводит нос на масле. */
const WINNER = 1;
const CONTENT = 2;
export const SKID = 3;

/** Повторяемый жребий, 0–1: одно зерно гонки и один ящик всегда дают одно число. */
export function lot(seed: number, ...keys: readonly number[]): number {
  let h = seed >>> 0;
  for (const key of keys) {
    h = (h + 0x9e3779b9 + key) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
    h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
    h = (h ^ (h >>> 15)) >>> 0;
  }
  return h / 4294967296;
}

/** Касание ящика кузовом или ракетой. t — в какой доле такта. */
export interface Touch {
  t: number;
  racer: Racer;
  row: number;
  spot: number;
  /** null — кузовом. */
  rocket: Rocket | null;
}

/**
 * Общие ящики на трассе. Кто коснулся, решается вместе с попаданиями ракет, а
 * предмет выдаётся в конце такта, когда известно, кто где едет.
 */
export class Crates {
  readonly rows: CrateLine[];
  private readonly track: Track;
  private readonly racers: readonly Racer[];
  private readonly seed: number;
  /** Кто что взял в этом такте. */
  private won: Touch[] = [];

  constructor(track: Track, racers: readonly Racer[], seed: number, on: boolean, laps: number) {
    this.track = track;
    this.racers = racers;
    this.seed = seed;
    const every = track.main.length;
    this.rows = !on ? [] : track.rows.map(({ id, at, spots }, index) => ({ id, index, at, every, passes: laps, crates: spots.map((q) => ({ ...q, wait: 0, turn: 0 })) }));
  }

  sync(io: StateIO): void {
    for (const { crates } of this.rows) {
      for (const crate of crates) {
        crate.wait = io.int(crate.wait);
        crate.turn = io.int(crate.turn);
      }
    }
    this.won = [];
  }

  /** Выдать предметы за касания этого такта и вернуть ящики, которым пора. */
  update(events: WorldEvent[]): void {
    for (const touch of this.won) this.give(touch, events);
    this.won = [];
    for (const { crates } of this.rows) {
      for (const crate of crates) {
        if (crate.wait === 0) continue;
        if (crate.wait > 1) crate.wait -= 1;
        else if (!this.racers.some((r) => r.race.finish === null && meets(r.car, crate, REACH.crate) && enterCar(r, crate, crate, CRATE_HALF + CLEAR) !== null)) {
          crate.wait = 0;
          crate.turn += 1;
        }
      }
    }
  }

  /** Каких ящиков машины коснулись кузовом за этот такт. Занятый слот и ряд, из которого уже взяли, не считаются. */
  bodies(): Touch[] {
    const out: Touch[] = [];
    for (const racer of this.racers) {
      if (!racer.solid || racer.fighter.item !== null) continue;
      for (const line of this.rows) {
        if (!opens(racer, line, passAt(line, racer.distance))) continue;
        this.each(line, (crate, spot) => {
          if (!meets(racer.car, crate, REACH.crate)) return;
          const t = enterCar(racer, crate, crate, CRATE_HALF);
          if (t !== null) out.push({ t, racer, row: line.index, spot, rocket: null });
        });
      }
    }
    return out;
  }

  /**
   * В какие ящики ракета попала на отрезке from → to. Стрелок должен ещё ехать,
   * слот у него пустой, и из ряда на своём следующем проезде он не брал. Иначе
   * ракета летит сквозь ящик.
   */
  shots(rocket: Rocket, from: Vec3, to: Vec3): Touch[] {
    const { owner: racer, def } = rocket;
    const out: Touch[] = [];
    if (rocket.seeker || racer.fighter.item !== null) return out;
    for (const line of this.rows) {
      if (!openAhead(racer, line)) continue;
      this.each(line, (crate, spot) => {
        if (!meets(to, crate, REACH.shot)) return;
        const t = enterCircle(crate, CRATE_HALF + def.radius, from, to);
        if (t !== null) out.push({ t, racer, row: line.index, spot, rocket });
      });
    }
    return out;
  }

  private each({ crates }: CrateLine, look: (crate: Crate, spot: number) => void): void {
    crates.forEach((crate, spot) => {
      if (crate.wait === 0) look(crate, spot);
    });
  }

  /** Ещё можно ли взять: за этот же такт ящик или машина могли уже найти себе пару. */
  open({ racer, row, spot }: Touch): boolean {
    return !this.won.some((w) => w.racer === racer || (w.row === row && w.spot === spot));
  }

  /**
   * Кому достался ящик из касаний в один и тот же миг. Кузов важнее ракеты, а
   * среди равных решает жребий: ни игроку, ни порядку машин преимущества нет.
   */
  award(touches: readonly Touch[]): Touch {
    // Машина задела два ящика сразу: её тот, что ближе к середине.
    const { row, spot } = touches.reduce((a, b) => (this.near(b) < this.near(a) ? b : a));
    const rivals = touches.filter((q) => q.row === row && q.spot === spot);
    const bodies = rivals.filter((q) => !q.rocket);
    const equal = (bodies.length > 0 ? bodies : rivals).sort((a, b) => (a.racer.id < b.racer.id ? -1 : 1));
    const winner = equal[Math.floor(lot(this.seed, WINNER, row, spot, this.rows[row].crates[spot].turn) * equal.length)];
    this.won.push(winner);
    return winner;
  }

  private near({ racer, rocket, row, spot }: Touch): number {
    const { x, y } = this.rows[row].crates[spot];
    const at = rocket ?? racer.car;
    return hypot(at.x - x, at.y - y);
  }

  private give({ racer, row, spot, t, rocket }: Touch, events: WorldEvent[]): void {
    const { fighter, race } = racer;
    const line = this.rows[row];
    const crate = line.crates[spot];
    const place = this.placeAt(racer, t);
    const opener = this.opener(racer, place);
    const { row: chances, rolled, item, why } = dropFor(opener, lot(this.seed, CONTENT, row, spot, crate.turn));
    const how = rocket ? "rocket" : "body";
    crate.wait = RESPAWN_TICKS;
    race.taken[row] = rocket ? passAhead(line, racer.before) : passAt(line, racer.before);
    race.frenzied ||= item === "frenzy";
    race.eased ||= opener.alone;
    race.dry = chances === "fourthFar" && !isBoost(item) ? race.dry + 1 : 0;
    fighter.item = item;
    racer.events.push({ type: "pickup", item, rolled, why, row: line.id, chances, place, gap: opener.ahead, how });
    events.push({ type: "crate", x: crate.x, y: crate.y, z: crate.z, by: racer.id, how });
  }

  /** Место в долю t этого такта: обгон мог случиться внутри него. */
  private placeAt(racer: Racer, t: number): number {
    const at = (r: Racer) => r.before + (r.distance - r.before) * t;
    const mine = at(racer);
    return 1 + this.racers.filter((r) => r !== racer && (r.race.finish !== null || at(r) > mine)).length;
  }

  /** Что вокруг машины, которая открывает ящик. */
  private opener(racer: Racer, place: number): Opener {
    const { fighter, race } = racer;
    const rivals = this.racers.filter((r) => r !== racer && r.race.finish === null);
    const { ahead, behind } = this.gaps(racer, rivals);
    return {
      place,
      ahead,
      behind,
      alone: this.alone(racer),
      whole: fighter.armour >= fighter.maxArmour || fighter.breach > 0,
      frenzied: race.frenzied,
      jammable: rivals.some((r) => r.fighter.grounded === 0 && r.fighter.frenzy === 0),
      dry: race.dry,
    };
  }

  /** Отставание от ближайшего едущего соперника впереди и отрыв от ближайшего сзади. До первых ворот — 0. */
  private gaps(racer: Racer, rivals: readonly Racer[]): Pick<Opener, "ahead" | "behind"> {
    const lap = this.track.main.length;
    const { time } = racer.race;
    let [front, rear]: (Racer | null)[] = [null, null];
    for (const r of rivals) {
      if (r.distance >= racer.distance) front = !front || r.distance < front.distance ? r : front;
      else rear = !rear || r.distance > rear.distance ? r : rear;
    }
    return {
      ahead: front && (gapNow(front, racer, time, lap) ?? 0),
      behind: rear && (gapNow(racer, rear, time, lap) ?? 0),
    };
  }

  private alone(racer: Racer): boolean {
    return this.racers.length > 1 && this.racers.every((r) => r === racer || r.race.finish !== null);
  }

  /**
   * Что изменилось с новыми местами. Лидеру «Шаленство» не положено: не успел
   * включить — остаётся нитро. Последнему на трассе воевать не с кем: вместо
   * оружия и защиты у него тоже нитро.
   */
  revise(order: readonly Racer[]): void {
    if (this.rows.length === 0) return;
    for (const racer of order) {
      const { fighter, race } = racer;
      if (race.finish !== null) continue;
      const { item } = fighter;
      const alone = this.alone(racer);
      if (item !== null && (alone ? !isBoost(item) : item === "frenzy" && racer === order[0])) {
        fighter.item = "nitro";
        race.eased ||= alone;
        racer.events.push({ type: "swapped", from: item, item: "nitro", why: alone ? "alone" : "leader" });
      }
      // Догнала или обогнала: обещанного ускорения больше не ждёт.
      if (race.dry > 0) {
        const place = order.indexOf(racer) + 1;
        const { ahead } = this.gaps(racer, order.filter((r) => r !== racer && r.race.finish === null));
        if (rowFor({ place, ahead, alone }) !== "fourthFar") race.dry = 0;
      }
    }
  }

  /** Ящик прямо на линии огня: стен и машин перед ним нет, и машина может его взять. */
  prizeFor(racer: Racer): Prize | null {
    const { car, fighter, pitch } = racer;
    const { front } = fighter.loadout;
    if (front.kind !== "rocket" || fighter.item !== null || !racer.canFight) return null;
    const reach = front.range + racer.def.length / 2;
    const to = { x: car.x + sin(car.heading) * reach, y: car.y + cos(car.heading) * reach };
    let best: Prize | null = null;
    for (const line of this.rows) {
      if (!openAhead(racer, line)) continue;
      this.each(line, (crate) => {
        const t = enterCircle(crate, CRATE_HALF + front.radius, car, to);
        if (t === null || (best && t * reach >= best.distance)) return;
        const climb = climbTo(car, crate, t * reach);
        if (Math.abs(climb - pitch) <= AIM_CLIMB) best = { crate, distance: t * reach, climb };
      });
    }
    const { crate, distance, climb } = (best as Prize | null) ?? { crate: null, distance: 0, climb: 0 };
    if (!crate) return null;
    const share = distance / reach;
    const end = { x: car.x + (to.x - car.x) * share, y: car.y + (to.y - car.y) * share, z: crate.z };
    if (!sees(this.track, car, end)) return null;
    if (this.racers.some((r) => r !== racer && r.solid && meets(r.car, car, REACH.level) && enterCar(r, car, end, front.radius, true) !== null)) return null;
    return { crate, distance, climb };
  }
}
