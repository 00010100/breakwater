import { dropFor, INSTEAD, RESPAWN_SECONDS } from "../content/drops";
import { CRATE_HALF } from "../content/items";
import { enterCar } from "./arsenal";
import { hypot } from "./math";
import type { Racer } from "./racer";
import type { Vec2 } from "./spline";
import type { StateIO } from "./state";
import type { Track } from "./track";
import type { WorldEvent } from "./types";

/** Ящик на своём месте в ряду. Один на всех: кто коснулся первым, тот и взял. */
export interface Crate extends Vec2 {
  offset: number;
  /** Через сколько тактов появится снова. 0 — стоит на дороге. */
  wait: number;
  /** Который это ящик на этом месте с начала гонки, с 0. */
  turn: number;
}

/** Ряд ящиков во время гонки. */
export interface CrateLine {
  id: string;
  /** Метры главного пути. */
  at: number;
  crates: Crate[];
}

const RESPAWN_TICKS = RESPAWN_SECONDS * 60;
/** Ящик не появится, пока машина ближе этого к его стенке, метры. */
const CLEAR = 0.3;
/** Что решает жребий: кому достался ящик и что в нём. */
const WINNER = 1;
const CONTENT = 2;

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

/** Касание ящика. t — в какой доле такта. */
interface Touch {
  t: number;
  racer: Racer;
  row: number;
  spot: number;
}

/** Общие ящики на трассе. Подбор разбирается один раз за такт, когда все машины уже проехали. */
export class Crates {
  readonly rows: CrateLine[];
  private readonly racers: readonly Racer[];
  private readonly seed: number;

  constructor(track: Track, racers: readonly Racer[], seed: number, on: boolean) {
    this.racers = racers;
    this.seed = seed;
    this.rows = !on ? [] : track.rows.map(({ id, at, spots }) => ({ id, at, crates: spots.map((q) => ({ ...q, wait: 0, turn: 0 })) }));
  }

  sync(io: StateIO): void {
    for (const { crates } of this.rows) {
      for (const crate of crates) {
        crate.wait = io.int(crate.wait);
        crate.turn = io.int(crate.turn);
      }
    }
  }

  update(events: WorldEvent[]): void {
    this.open(events);
    for (const { crates } of this.rows) {
      for (const crate of crates) {
        if (crate.wait === 0) continue;
        if (crate.wait > 1) crate.wait -= 1;
        else if (!this.racers.some((r) => r.race.finish === null && enterCar(r, crate, crate, CRATE_HALF + CLEAR) !== null)) {
          crate.wait = 0;
          crate.turn += 1;
        }
      }
    }
  }

  /** Кто первым коснулся, тот и взял. Занятый слот и второй ящик из ряда за круг не считаются. */
  private open(events: WorldEvent[]): void {
    let touches = this.touches();
    while (touches.length > 0) {
      const t = Math.min(...touches.map((q) => q.t));
      const first = touches.filter((q) => q.t === t);
      // Машина задела два ящика в один миг: её тот, что ближе к середине кузова.
      const { row, spot } = first.reduce((a, b) => (this.near(b) < this.near(a) ? b : a));
      const crate = this.rows[row].crates[spot];
      const rivals = first.filter((q) => q.row === row && q.spot === spot);
      // Коснулись одновременно: ни игроку, ни порядку машин преимущества нет.
      const { racer } = rivals[Math.floor(lot(this.seed, WINNER, row, spot, crate.turn) * rivals.length)];
      this.give(racer, row, crate, lot(this.seed, CONTENT, row, spot, crate.turn), t);
      events.push({ type: "crate", x: crate.x, y: crate.y, by: racer.id });
      touches = touches.filter((q) => q.racer !== racer && !(q.row === row && q.spot === spot));
    }
  }

  private near({ racer, row, spot }: Touch): number {
    const { x, y } = this.rows[row].crates[spot];
    return hypot(racer.car.x - x, racer.car.y - y);
  }

  private touches(): Touch[] {
    const out: Touch[] = [];
    for (const racer of this.racers) {
      if (!racer.solid || racer.race.lap === 0 || racer.fighter.item !== null) continue;
      this.rows.forEach(({ id, crates }, row) => {
        if (racer.race.pickups.includes(id)) return;
        crates.forEach((crate, spot) => {
          if (crate.wait > 0) return;
          const t = enterCar(racer, crate, crate, CRATE_HALF);
          if (t !== null) out.push({ t, racer, row, spot });
        });
      });
    }
    return out;
  }

  private give(racer: Racer, row: number, crate: Crate, chance: number, t: number): void {
    const { fighter, race } = racer;
    const place = this.placeAt(racer, t);
    const whole = fighter.armour >= fighter.maxArmour || fighter.breach > 0;
    const item = dropFor({ place, whole, frenzied: race.frenzied }, chance);
    const { id } = this.rows[row];
    crate.wait = RESPAWN_TICKS;
    race.pickups.push(id);
    race.frenzied ||= item === "frenzy";
    fighter.item = item;
    racer.events.push({ type: "pickup", item, row: id, place });
  }

  /** Место в долю t этого такта: обгон мог случиться внутри него. */
  private placeAt(racer: Racer, t: number): number {
    const at = (r: Racer) => r.before + (r.distance - r.before) * t;
    const mine = at(racer);
    return 1 + this.racers.filter((r) => r !== racer && (r.race.finish !== null || at(r) > mine)).length;
  }

  /** Лидеру «Шаленство» не положено: не успел включить — остаётся обычное нитро. Начатое доигрывает. */
  crown(leader: Racer): void {
    if (leader.fighter.item !== "frenzy") return;
    leader.fighter.item = INSTEAD.leader;
    leader.events.push({ type: "swapped", from: "frenzy", item: INSTEAD.leader });
  }
}
