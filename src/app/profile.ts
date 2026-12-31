import { type CarDef, type CarId, CARS, carOf } from "../game/content/cars";
import { type CupId, CUPS, cupDef, isCup } from "../game/content/cups";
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
import { CUP_RULES, type CupRecord, type CupRow, type CupStage, type CupState, placeIn, retireCounts, rowsOf } from "../game/cup";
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

/** Когда профиль этого браузера записан в последний раз. */
const SAVED_KEY = "breakwater.profile.at";

const TEAM_IDS: readonly string[] = [PLAYER.id, ...RIVALS.map((r) => r.id)];
/** Номер кубка: билет сервера или случайный. */
export const CUP_ID = /^[\w-]{1,64}$/;

/** Столько законченных кубков хранит история: старые уходят, счётчики остаются. */
export const CUP_HISTORY = 150;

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
  /** Выбранный кубок. */
  pack: CupId;
  /** Начатые серии: по одной на кубок. */
  runs: Partial<Record<CupId, CupState>>;
  /** Законченные кубки, новые сверху. */
  cups: CupRecord[];
  /** Сколько кубков закончено, выиграно и сколько раз игрок был в тройке. Первое и третье считаются с появления истории. */
  cupsDone: number;
  cupsWon: number;
  podiums: number;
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
  pack: CUPS[0].id,
  runs: {},
  cups: [],
  cupsDone: 0,
  cupsWon: 0,
  podiums: 0,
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
  // До второго кубка победа была только в портовом: у победителя его ливрея есть всегда.
  const firstCup = !isRecord(raw.runs) && out.cupsWon > 0;
  for (const { id } of LIVERIES) {
    if ((liveries.includes(id) || (firstCup && id === "port")) && !out.liveries.includes(id)) out.liveries.push(id);
  }
  const livery = out.liveries.find((id) => id === raw.livery);
  if (livery) out.livery = livery;
  out.track = trackInfo(String(raw.track)).id;
  out.level = levelOf(raw.level).id;

  out.cups = (Array.isArray(raw.cups) ? raw.cups : []).map(repairRecord).filter((r) => r !== null).slice(0, CUP_HISTORY);
  out.cupsDone = Math.max(count(raw.cupsDone), out.cups.length);
  out.podiums = Math.max(count(raw.podiums), out.cups.filter((r) => placeIn(r, PLAYER.id) <= 3).length);
  if (isCup(raw.pack)) out.pack = raw.pack;
  // Прежняя запись знала одну серию, и она всегда портовая.
  const runs = isRecord(raw.runs) ? Object.values(raw.runs) : [raw.cup];
  for (const run of runs.map(repairCup)) {
    if (!run) continue;
    out.runs[run.cup] = run;
    // Все гонки пройдены, а итог не подведён: так бывает с записью, сделанной до истории.
    if (run.stages.length === cupDef(run.cup).tracks.length) closeCup(out, run.cup, 0, base === everything);
  }
  const best = record(raw.best);
  for (const { id } of TRACKS) {
    const t = has(best, id) ? best[id] : null;
    if (typeof t === "number" && Number.isFinite(t) && t > 0) out.best[id] = t;
  }
  return out;
}

/** Начатый кубок из записи. null — его нет или он испорчен. */
function repairCup(saved: unknown): CupState | null {
  const raw = record(saved);
  if (Array.isArray(raw.results)) return oldCup(raw.results, raw.level);
  const { id: cup, tracks } = cupDef(raw.cup);
  const stages = Array.isArray(raw.stages) ? raw.stages.map(repairStage) : [];
  if (typeof raw.id !== "string" || !CUP_ID.test(raw.id) || stages.length > tracks.length || !stages.every((s, i) => s?.track === tracks[i])) return null;
  const names = record(raw.names);
  return {
    id: raw.id,
    cup,
    rules: count(raw.rules) || CUP_RULES,
    level: levelOf(raw.level).id,
    started: count(raw.started),
    names: Object.fromEntries([PLAYER, ...RIVALS].map(({ id, name }) => [id, typeof names[id] === "string" ? String(names[id]).slice(0, 24) : name])),
    stages: stages as CupStage[],
  };
}

/** До версии 0.4 от кубка хранился только порядок машин на финише. */
function oldCup(results: unknown[], level: unknown): CupState | null {
  const { id: cup, tracks } = CUPS[0];
  if (results.length === 0 || results.length > tracks.length || !results.every(isOrder)) return null;
  const stages = results.map((order, i): CupStage => ({ track: tracks[i], order: [...order], times: [], car: null }));
  // Номер выводится из самой записи: сколько раз её ни прочитай, это один и тот же кубок.
  const id = `old-${results.map((order) => TEAM_IDS.map((t) => order.indexOf(t)).join("")).join("-")}`;
  // Кубок, начатый до уровней, шёл против средних соперников.
  return { id, cup, rules: CUP_RULES - 1, level: levelOf(level).id, started: 0, names: teamNames(), stages };
}

function repairStage(saved: unknown): CupStage | null {
  const { track, order, times, car } = record(saved);
  if (!TRACKS.some((t) => t.id === track) || !isOrder(order)) return null;
  const valid = Array.isArray(times) && times.length === order.length && times.every((t) => t === null || (typeof t === "number" && t > 0 && Number.isFinite(t)));
  return { track: track as TrackId, order: [...order], times: valid ? [...times] : [], car: CARS.find((c) => c.id === car)?.id ?? null };
}

function repairRecord(saved: unknown): CupRecord | null {
  const cup = repairCup(saved);
  const raw = record(saved);
  if (!cup || cup.stages.length !== cupDef(cup.cup).tracks.length || !isOrder(raw.order)) return null;
  const { points } = raw;
  if (!Array.isArray(points) || points.length !== TEAM_IDS.length || !points.every((p) => typeof p === "number")) return null;
  const prize = raw.prize === "granted" || raw.prize === "owned" ? raw.prize : null;
  return { ...cup, ended: count(raw.ended), order: [...raw.order], points: [...points], prize, seen: raw.seen === true, restored: raw.restored === true };
}

const teamNames = (): Record<string, string> => Object.fromEntries([PLAYER, ...RIVALS].map((t) => [t.id, t.name]));

/**
 * Подвести итог пройденного кубка: запись в истории, счётчики, приз за победу и
 * место для следующей серии. Всё это одно изменение профиля.
 */
function closeCup(data: ProfileData, pack: CupId, now: number, training = false): CupRecord {
  const cup = data.runs[pack]!;
  const rows = rowsOf(cup, TEAM_IDS);
  const place = rows.findIndex((r) => r.id === PLAYER.id) + 1;
  const prize = place !== 1 || training ? null : grant(data, pack);
  const restored = cup.stages.some((s) => s.times.length === 0);
  const done: CupRecord = { ...cup, ended: now, order: rows.map((r) => r.id), points: rows.map((r) => r.points), prize, seen: false, restored };
  delete data.runs[pack];
  data.cups = [done, ...data.cups].slice(0, CUP_HISTORY);
  data.cupsDone += 1;
  if (place <= 3) data.podiums += 1;
  if (place === 1) data.cupsWon += 1;
  return done;
}

/** Ливрея за первую победу в кубке. owned — она уже есть. */
function grant(data: ProfileData, pack: CupId): "granted" | "owned" {
  const fresh = LIVERIES.filter((l) => l.cup === pack && !data.liveries.includes(l.id));
  data.liveries.push(...fresh.map((l) => l.id));
  return fresh.length > 0 ? "granted" : "owned";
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
  /** Запись отложена: идёт изменение из нескольких шагов. */
  private held = 0;

  constructor(store: Store, free = false) {
    this.store = store;
    this.free = free;
    this.data = free ? repairProfile(parse(store.read(FREE_KEY)), everything) : load(store);
    // Перенесённое из старых настроек сохраняем сразу: их скоро перезапишут.
    this.save();
  }

  /** Профиль из готовых данных, без браузера: так его ведёт сервер. */
  static of(data: unknown): Profile {
    return new Profile(memoryStore({ [KEY]: JSON.stringify(data ?? {}) }));
  }

  save(): void {
    if (this.held > 0) return;
    const text = JSON.stringify(this.data);
    const key = this.free ? FREE_KEY : KEY;
    if (this.store.read(key) === text) return;
    this.store.write(key, text);
    if (!this.free) this.store.write(SAVED_KEY, String(Date.now()));
  }

  /** Когда прогресс этого браузера менялся, мс. 0 — неизвестно. */
  get savedAt(): number {
    return Number(this.store.read(SAVED_KEY)) || 0;
  }

  /** Несколько изменений одной записью: в хранилище попадёт либо всё, либо ничего. */
  together<T>(change: () => T): T {
    this.held += 1;
    try {
      return change();
    } finally {
      this.held -= 1;
      this.save();
    }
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
    return (cup && this.run?.level) || this.data.level;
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

  /** Выбрать кубок. Начатые серии в других кубках ждут на месте. */
  choosePack(id: CupId): void {
    this.data.pack = cupDef(id).id;
    this.save();
  }

  /** Начатая серия выбранного кубка. null — она ещё не идёт. */
  get run(): CupState | null {
    return this.data.runs[this.data.pack] ?? null;
  }

  /** Трассы выбранного кубка по порядку. */
  get cupTracks(): readonly TrackId[] {
    return cupDef(this.data.pack).tracks;
  }

  /** Номер следующей гонки кубка, с 0. */
  get cupRace(): number {
    return this.run?.stages.length ?? 0;
  }

  /** Трасса, где пройдёт следующая гонка кубка. */
  get cupTrack(): TrackId {
    return this.cupTracks[Math.min(this.cupRace, this.cupTracks.length - 1)];
  }

  /**
   * Записать пройденный этап серии id в кубке pack. Каждый этап записывается один
   * раз, а последний сразу подводит итог. Первый начинает серию и закрепляет
   * сложность. false — этот этап уже записан или идёт другая серия.
   */
  recordStage(
    index: number,
    stage: Pick<CupStage, "order" | "times" | "car">,
    id: string,
    level: LevelId = this.data.level,
    pack: CupId = this.data.pack,
    now = Date.now(),
  ): boolean {
    const { data } = this;
    const { tracks } = cupDef(pack);
    const going = data.runs[pack];
    if (index !== (going?.stages.length ?? 0) || !isOrder(stage.order) || !CUP_ID.test(id)) return false;
    if (going ? going.id !== id : index !== 0 || data.cups.some((r) => r.id === id)) return false;
    const run = (data.runs[pack] ??= { id, cup: pack, rules: CUP_RULES, level, started: now, names: teamNames(), stages: [] });
    run.stages.push({ track: tracks[index], order: [...stage.order], times: stage.times.map((t) => t && Math.round(t * 1000) / 1000), car: stage.car });
    if (run.stages.length === tracks.length) closeCup(data, pack, now, this.free);
    this.save();
    return true;
  }

  /** Победа в сетевом кубке: его таблицу ведёт сервер, здесь только приз. */
  winCup(pack: CupId): "granted" | "owned" {
    const prize = grant(this.data, pack);
    this.save();
    return prize;
  }

  /** Таблица начатого кубка. */
  get cupRows(): CupRow[] {
    return rowsOf(this.run ?? { stages: [] }, TEAM_IDS);
  }

  /** Гонка, брошенная после финиша соперников, идёт в зачёт серии. */
  get retireCounts(): boolean {
    return retireCounts(this.run);
  }

  /** Законченный кубок по номеру. */
  cupOf(id: string): CupRecord | undefined {
    return this.data.cups.find((r) => r.id === id);
  }

  /** Итоги, которые игрок ещё не видел. */
  get unseenCup(): CupRecord | null {
    return this.data.cups.find((r) => !r.seen) ?? null;
  }

  /** Игрок посмотрел итоги и закрыл их. */
  seeCup(id: string): boolean {
    const cup = this.cupOf(id);
    if (!cup) return false;
    cup.seen = true;
    this.save();
    return true;
  }

  /** Бросить начатую серию. Соседний кубок не меняется. */
  dropCup(pack: CupId = this.data.pack): void {
    delete this.data.runs[pack];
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
