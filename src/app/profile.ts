import { type CarDef, type CarId, CARS, carOf } from "../game/content/cars";
import { MINE_AFTER_RACES, PRICES, REWARDS, STARTER_CARS, stepPrice } from "../game/content/economy";
import { LIVERIES, type LiveryId, type PaintId, PAINTS, paintOf } from "../game/content/paints";
import { DEFAULT_LEVEL, type LevelId, levelOf, PLAYER, RIVALS } from "../game/content/rivals";
import { type TrackId, trackInfo, TRACKS } from "../game/content/tracks";
import {
  type CarLevels,
  type Level,
  MAX_LEVEL,
  type ModuleState,
  PART_IDS,
  type PartId,
  type SetupSpec,
  setupOf,
  STOCK,
  tuneCar,
} from "../game/content/upgrades";
import { FRONT_IDS, type FrontId, isFront, MODULE_IDS, type ModuleId, TRAP_IDS, type TrapId } from "../game/content/weapons";
import { CUP_TRACKS, type CupRow, cupTable } from "../game/cup";
import type { Setup } from "../game/match";
import { memoryStore, type Store } from "./store";

export const PROFILE_VERSION = 1;
const KEY = "breakwater.profile";
/** Тестовый профиль режима свободного выбора: с настоящим не смешивается. */
const FREE_KEY = "breakwater.profile.free";
/** Сюда уходит запись, которую не удалось прочитать: вдруг её получится спасти. */
const BROKEN_KEY = "breakwater.profile.broken";
/** До пятого этапа цвет и ловушка лежали вместе с настройками. */
const OLD_KEY = "breakwater.settings";

const TEAM_IDS: readonly string[] = [PLAYER.id, ...RIVALS.map((r) => r.id)];

export interface CupState {
  /** Порядок машин на финише каждой прошедшей гонки. */
  results: string[][];
  /** Сложность соперников: одна на все три гонки. */
  level: LevelId;
}

export interface ProfileData {
  version: number;
  credits: number;
  /** Законченные гонки. */
  races: number;
  car: CarId;
  /** Свои машины и их детали. */
  cars: Record<CarId, CarLevels>;
  front: FrontId;
  rear: TrapId;
  /** Открытые модули. */
  modules: Partial<Record<ModuleId, ModuleState>>;
  paint: PaintId;
  livery: LiveryId;
  liveries: LiveryId[];
  track: TrackId;
  /** Сложность соперников. */
  level: LevelId;
  /** Начатый кубок. null — кубок не идёт. */
  cup: CupState | null;
  /** Сколько кубков выиграно. */
  cupsWon: number;
  /** Лучший круг на каждой трассе, секунды. */
  best: Record<TrackId, number>;
}

/** Покупка, на которую можно показать игроку: что это и сколько стоит. */
export type Offer =
  | { kind: "part"; part: PartId; price: number }
  | { kind: "module"; module: ModuleId; price: number }
  | { kind: "car"; car: CarId; price: number };

const stock = (ids: readonly CarId[]): Record<CarId, CarLevels> => Object.fromEntries(ids.map((id) => [id, { ...STOCK }]));

const starter = (): ProfileData => ({
  version: PROFILE_VERSION,
  credits: 0,
  races: 0,
  car: STARTER_CARS[0],
  cars: stock(STARTER_CARS),
  front: "rocket",
  rear: "oil",
  modules: { rocket: { level: 1, alt: false }, oil: { level: 1, alt: false } },
  paint: PAINTS[0].id,
  livery: LIVERIES[0].id,
  liveries: [LIVERIES[0].id],
  track: TRACKS[0].id,
  level: DEFAULT_LEVEL,
  cup: null,
  cupsWon: 0,
  best: {},
});

/** Всё открыто: для тестовых сборок. */
const everything = (): ProfileData => ({
  ...starter(),
  races: MINE_AFTER_RACES,
  cars: stock(CARS.map((c) => c.id)),
  modules: Object.fromEntries(MODULE_IDS.map((id) => [id, { level: 1, alt: false }])),
  liveries: LIVERIES.map((l) => l.id),
});

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const record = (v: unknown): Raw => (isRecord(v) ? v : {});
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
const level = (v: unknown): Level => (v === 2 || v === 3 ? v : 1);
const has = (o: Raw, key: string): boolean => Object.hasOwn(o, key);

/**
 * Привести запись к виду, с которым игра точно работает. Каждое поле
 * проверяется отдельно: одно испорченное не отнимает остальной прогресс.
 */
export function repairProfile(saved: unknown, base: () => ProfileData = starter): ProfileData {
  const out = base();
  const raw = record(saved);
  out.credits = count(raw.credits);
  out.races = Math.max(out.races, count(raw.races));
  out.cupsWon = count(raw.cupsWon);

  const cars = record(raw.cars);
  for (const { id } of CARS) {
    if (!has(cars, id) || !isRecord(cars[id])) continue;
    const parts = cars[id] as Raw;
    out.cars[id] = { engine: level(parts.engine), tyres: level(parts.tyres), hull: level(parts.hull) };
  }
  const modules = record(raw.modules);
  for (const id of MODULE_IDS) {
    if (!has(modules, id) || !isRecord(modules[id])) continue;
    const m = modules[id] as Raw;
    const own = level(m.level);
    out.modules[id] = { level: own, alt: m.alt === true && own === MAX_LEVEL };
  }
  if (out.races >= MINE_AFTER_RACES) out.modules.mine ??= { level: 1, alt: false };

  if (typeof raw.car === "string" && Object.hasOwn(out.cars, raw.car)) out.car = raw.car;
  const front = FRONT_IDS.find((id) => id === raw.front);
  if (front && out.modules[front]) out.front = front;
  const rear = TRAP_IDS.find((id) => id === raw.rear);
  if (rear && out.modules[rear]) out.rear = rear;

  out.paint = paintOf(String(raw.paint)).id;
  const liveries = Array.isArray(raw.liveries) ? raw.liveries : [];
  // Ливрея команды — награда за кубок: у победителя она есть всегда.
  for (const { id } of LIVERIES) {
    if ((liveries.includes(id) || out.cupsWon > 0) && !out.liveries.includes(id)) out.liveries.push(id);
  }
  const livery = out.liveries.find((id) => id === raw.livery);
  if (livery) out.livery = livery;
  out.track = trackInfo(String(raw.track)).id;
  out.level = levelOf(raw.level).id;

  const { results, level: cupLevel } = record(raw.cup);
  if (Array.isArray(results) && results.length <= CUP_TRACKS.length && results.every(isOrder)) {
    // Кубок, начатый до уровней, шёл против средних соперников.
    out.cup = { results: results.map((r) => [...r]), level: levelOf(cupLevel).id };
  }
  const best = record(raw.best);
  for (const { id } of TRACKS) {
    const t = has(best, id) ? best[id] : null;
    if (typeof t === "number" && Number.isFinite(t) && t > 0) out.best[id] = t;
  }
  return out;
}

/** Все четыре команды, каждая один раз. */
const isOrder = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length === TEAM_IDS.length && TEAM_IDS.every((id) => v.includes(id));

const parse = (text: string | null): unknown => {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
};

/** Цвет, ловушка и число заездов из настроек четвёртого этапа. */
function fromOldSettings(store: Store): ProfileData {
  const old = record(parse(store.read(OLD_KEY)));
  const mine = old.trap === "mine";
  return repairProfile({
    // Кто уже ездил с миной, её не теряет.
    races: mine ? Math.max(MINE_AFTER_RACES, count(old.races)) : count(old.races),
    rear: old.trap,
    paint: old.paint,
  });
}

function load(store: Store): ProfileData {
  const text = store.read(KEY);
  if (text === null) return fromOldSettings(store);
  const saved = parse(text);
  if (!isRecord(saved)) store.write(BROKEN_KEY, text);
  return repairProfile(saved);
}

/**
 * Гость: деньги, гараж и кубок. Живёт только в этом браузере. Все покупки идут
 * через этот класс, после каждой прогресс сразу записывается.
 */
export class Profile {
  data: ProfileData;
  private readonly store: Store;
  /** Режим свободного выбора: всё открыто и ничего не стоит. */
  readonly free: boolean;

  constructor(store: Store, free = false) {
    this.store = store;
    this.free = free;
    this.data = free ? repairProfile(parse(store.read(FREE_KEY)), everything) : load(store);
    this.settleCup();
    // Перенесённое из старых настроек сохраняем сразу: их скоро перезапишут.
    this.save();
  }

  /** Профиль из готовых данных, без браузера: так его ведёт сервер. */
  static of(data: unknown): Profile {
    return new Profile(memoryStore({ [KEY]: JSON.stringify(data ?? {}) }));
  }

  save(): void {
    this.store.write(this.free ? FREE_KEY : KEY, JSON.stringify(this.data));
  }

  /** Начать с нуля: стартовый комплект и ноль кредитов. */
  reset(): void {
    this.data = this.free ? everything() : starter();
    this.save();
  }

  // ─── Машина ───────────────────────────────────────────────────────────

  ownsCar(id: CarId): boolean {
    return Object.hasOwn(this.data.cars, id);
  }

  levels(car: CarId = this.data.car): CarLevels {
    return this.data.cars[car] ?? STOCK;
  }

  /** Машина с купленными деталями. */
  tuned(car: CarId = this.data.car): CarDef {
    return tuneCar(carOf(car), this.levels(car));
  }

  chooseCar(id: CarId): boolean {
    if (!this.ownsCar(id)) return false;
    this.data.car = id;
    this.save();
    return true;
  }

  buyCar(id: CarId): boolean {
    if (this.ownsCar(id) || !CARS.some((c) => c.id === id) || !this.pay(PRICES.car)) return false;
    this.data.cars[id] = { ...STOCK };
    this.data.car = id;
    this.save();
    return true;
  }

  /** Цена следующего шага детали. null — больше некуда. */
  partPrice(part: PartId, car: CarId = this.data.car): number | null {
    return this.ownsCar(car) ? this.price(this.levels(car)[part]) : null;
  }

  upgradePart(part: PartId): boolean {
    const { car } = this.data;
    const own = this.levels(car);
    const next = this.raise(own[part]);
    if (next === null) return false;
    this.data.cars[car] = { ...own, [part]: next };
    this.save();
    return true;
  }

  // ─── Оружие ───────────────────────────────────────────────────────────

  /** Состояние открытого модуля. undefined — ещё не открыт. */
  module(id: ModuleId): ModuleState | undefined {
    return this.data.modules[id];
  }

  /** Поставить модуль на его место: передний или задний. */
  fit(id: ModuleId): boolean {
    if (!this.module(id)) return false;
    if (isFront(id)) this.data.front = id;
    else this.data.rear = id;
    this.save();
    return true;
  }

  isFitted(id: ModuleId): boolean {
    return this.data.front === id || this.data.rear === id;
  }

  /** Покупается только дробовик: мина открывается сама. */
  buyModule(id: ModuleId): boolean {
    if (id !== "shotgun" || this.module(id) || !this.pay(PRICES.shotgun)) return false;
    this.data.modules[id] = { level: 1, alt: false };
    this.data.front = id;
    this.save();
    return true;
  }

  modulePrice(id: ModuleId): number | null {
    const own = this.module(id);
    return own ? this.price(own.level) : null;
  }

  upgradeModule(id: ModuleId): boolean {
    const own = this.module(id);
    const next = own ? this.raise(own.level) : null;
    if (!own || next === null) return false;
    this.data.modules[id] = { level: next, alt: own.alt && next === MAX_LEVEL };
    this.save();
    return true;
  }

  /** Сменная настройка третьего уровня. */
  setAlt(id: ModuleId, alt: boolean): boolean {
    const own = this.module(id);
    if (own?.level !== MAX_LEVEL) return false;
    this.data.modules[id] = { ...own, alt };
    this.save();
    return true;
  }

  // ─── Вид и трасса ─────────────────────────────────────────────────────

  choosePaint(id: PaintId): void {
    this.data.paint = paintOf(id).id;
    this.save();
  }

  chooseLivery(id: LiveryId): boolean {
    if (!this.data.liveries.includes(id)) return false;
    this.data.livery = id;
    this.save();
    return true;
  }

  chooseTrack(id: TrackId): void {
    this.data.track = trackInfo(id).id;
    this.save();
  }

  chooseLevel(id: LevelId): void {
    this.data.level = levelOf(id).id;
    this.save();
  }

  /** Сложность следующей гонки. Начатый кубок держит свою до конца. */
  levelFor(cup: boolean): LevelId {
    return cup && this.data.cup ? this.data.cup.level : this.data.level;
  }

  /** На чём игрок выедет в следующий заезд: названия и уровни. */
  get spec(): SetupSpec {
    const { car, front, rear, modules } = this.data;
    return { car, levels: this.levels(), front, rear, modules: { [front]: modules[front], [rear]: modules[rear] } };
  }

  /** То же самое готовыми числами. */
  get setup(): Setup {
    return setupOf(this.spec);
  }

  // ─── Гонки и кубок ────────────────────────────────────────────────────

  /** Игрок финишировал. Возвращает награду и что открылось. */
  finishRace(place: number, track: TrackId, bestLap: number | null): { reward: number; mine: boolean } {
    const { data } = this;
    const reward = this.free ? 0 : REWARDS[place - 1];
    data.credits += reward;
    data.races += 1;
    const mine = data.races >= MINE_AFTER_RACES && !data.modules.mine;
    if (mine) data.modules.mine = { level: 1, alt: false };
    if (bestLap !== null) data.best[track] = Math.min(bestLap, data.best[track] ?? Infinity);
    this.save();
    return { reward, mine };
  }

  /** Номер следующей гонки кубка, с 0. */
  get cupRace(): number {
    return this.data.cup?.results.length ?? 0;
  }

  /** Трасса, где пройдёт следующая гонка кубка. */
  get cupTrack(): TrackId {
    return CUP_TRACKS[Math.min(this.cupRace, CUP_TRACKS.length - 1)];
  }

  /**
   * Порядок машин в гонке кубка. Пока соперники доезжают, порядок может
   * поменяться, поэтому ту же гонку можно записать ещё раз. Первая запись
   * закрепляет сложность за всей серией.
   */
  recordCup(race: number, order: readonly string[], level: LevelId = this.data.level): void {
    if (!isOrder(order) || race < 0 || race > this.cupRace || race >= CUP_TRACKS.length) return;
    this.data.cup ??= { results: [], level };
    this.data.cup.results[race] = [...order];
    this.save();
  }

  get cupRows(): CupRow[] {
    return cupTable(this.data.cup?.results ?? [], TEAM_IDS);
  }

  /** Все три гонки кубка пройдены. */
  get cupDone(): boolean {
    return this.cupRace === CUP_TRACKS.length;
  }

  /** Закрыть пройденный кубок. Победа открывает ливрею портовой команды. */
  settleCup(): void {
    if (!this.cupDone) return;
    if (this.cupRows[0].id === PLAYER.id) {
      this.data.cupsWon += 1;
      for (const { id } of LIVERIES) if (!this.data.liveries.includes(id)) this.data.liveries.push(id);
    }
    this.data.cup = null;
    this.save();
  }

  dropCup(): void {
    this.data.cup = null;
    this.save();
  }

  // ─── Деньги ───────────────────────────────────────────────────────────

  canPay(price: number): boolean {
    return this.free || this.data.credits >= price;
  }

  /** Самая дешёвая покупка из доступных сейчас. Улучшения своей машины важнее. */
  get offer(): Offer | null {
    if (this.free) return null;
    const { car, front, rear } = this.data;
    const all: Offer[] = [];
    for (const part of PART_IDS) {
      const price = this.partPrice(part);
      if (price !== null) all.push({ kind: "part", part, price });
    }
    for (const id of [front, rear] as const) {
      const price = this.modulePrice(id);
      if (price !== null) all.push({ kind: "module", module: id, price });
    }
    if (!this.module("shotgun")) all.push({ kind: "module", module: "shotgun", price: PRICES.shotgun });
    const other = CARS.find((c) => c.id !== car && !this.ownsCar(c.id));
    if (other) all.push({ kind: "car", car: other.id, price: PRICES.car });
    return all.filter((o) => this.canPay(o.price)).sort((a, b) => a.price - b.price)[0] ?? null;
  }

  private price(own: Level): number | null {
    // В свободном режиме после третьего уровня снова идёт первый.
    return this.free ? 0 : stepPrice(own);
  }

  /** Оплатить следующий уровень. null — не хватает денег или уровень последний. */
  private raise(own: Level): Level | null {
    if (this.free) return own === MAX_LEVEL ? 1 : ((own + 1) as Level);
    const price = stepPrice(own);
    return price !== null && this.pay(price) ? ((own + 1) as Level) : null;
  }

  private pay(price: number): boolean {
    if (!this.canPay(price)) return false;
    if (!this.free) this.data.credits -= price;
    return true;
  }
}
