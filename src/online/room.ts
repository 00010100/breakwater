import { seeded } from "../game/ai/random";
import { type CarId, CARS } from "../game/content/cars";
import { type CupId } from "../game/content/cups";
import { distinct, type PaintId, paintOf } from "../game/content/paints";
import { type LevelId, type RivalDef, RIVALS, type TeamDef } from "../game/content/rivals";
import type { TrackId } from "../game/content/tracks";
import { type SetupSpec, setupOf, STOCK } from "../game/content/upgrades";
import type { FrontId, TrapId } from "../game/content/weapons";
import { COUNTDOWN_SECONDS, LAPS } from "../game/match";
import type { Feats, Shots } from "../game/shots";
import type { RacerEntry } from "../game/sim/racer";
import { Simulation } from "../game/sim/sim";
import type { Track } from "../game/sim/track";
import type { SimEvent, WorldEvent } from "../game/sim/types";
import type { LapLine } from "./laps";

// Живая гонка до четырёх человек. Физику, попадания и места считает сервер.
// Здесь то, что игра и сервер обязаны понимать одинаково: кто на чём стоит на
// решётке и какие сообщения ходят. Нажатия и снимки описывает wire.ts.

/** Версия сообщений. Игра другой версии получает «оновити сторінку», а не странную гонку. */
export const PROTOCOL = 6;
export const SEATS = 4;
/** Меньше стольких людей интернет-гонка не начинается. */
export const MIN_HUMANS = 2;
/** Снимок уходит раз в столько тактов: 20 в секунду. */
export const SNAPSHOT_TICKS = 3;
/** Нажатия уходят раз в столько тактов: 30 в секунду. Выстрел и ловушка не ждут. */
export const INPUT_TICKS = 2;
/** Столько ждём между этапами кубка, секунды. */
export const BREAK_SECONDS = 30;
/** Столько место ждёт пропавшего игрока. Потом его машину до конца ведёт бот, секунды. */
export const RETURN_SECONDS = 30;
/** Когда на трассе остался один, на остальное у него столько секунд. */
export const LAST_SECONDS = 60;

/** Что игрок выбрал в гараже. Есть ли у него эта машина и детали, знает сервер. */
export interface Look {
  car: CarId;
  paint: PaintId;
  front: FrontId;
  trap: TrapId;
  /** Дрифт — настройка игрока, как камера: каждый едет со своей. */
  drift: boolean;
}

/** Условия комнаты. Меняет их хозяин. */
export interface RoomRules {
  track: TrackId;
  /** null — одна гонка на трассе track. */
  cup: CupId | null;
  /** Свободные места занимают боты. */
  bots: boolean;
  level: LevelId;
  /** Своя машина с улучшениями. Иначе у всех заводские, и годится любая. */
  own: boolean;
}

/** Участник одного заезда. */
export interface Entrant {
  /** p1–p4 у людей, у ботов их обычное имя команды. */
  id: string;
  /** Место в комнате. */
  seat: number;
  name: string;
  bot: boolean;
  paint: PaintId | null;
  spec: SetupSpec;
  drift: boolean;
  /** Вместо кого едет бот: место за этим человеком остаётся. */
  stands?: string;
}

/** Условия одного заезда. */
export interface RaceStart {
  /** Номер заезда в комнате: по нему игра отличает реванш от повторного подключения. */
  n: number;
  /** Номер гонки в базе: у всех участников один. */
  race: string;
  track: TrackId;
  level: LevelId;
  seed: number;
  entrants: Entrant[];
  /** Гонка идёт в рейтинг. */
  rated: boolean;
  own: boolean;
  /** Который это этап кубка, с 1. null — обычная гонка. */
  stage: { cup: CupId; number: number; of: number } | null;
}

/** Все заводские: так едут на равных условиях. */
export const equalSpec = ({ car, front, trap }: Look): SetupSpec => ({ car, levels: STOCK, front, rear: trap, modules: {} });

/** Бот на это место: тот из трёх, кого ещё нет. */
export const botEntrant = (bot: RivalDef, seat: number, stands?: string): Entrant => ({
  id: bot.id,
  seat,
  name: bot.name,
  bot: true,
  paint: null,
  spec: { car: bot.car, levels: STOCK, front: bot.fight.front, rear: bot.fight.trap, modules: {} },
  drift: true,
  ...(stands !== undefined && { stands }),
});

/** Собрать заезд. Боты стартуют спереди, люди за ними в случайном порядке. */
export function buildRace(track: Track, { seed, entrants }: RaceStart): { sim: Simulation; teams: TeamDef[] } {
  const { grid } = track.def;
  const random = seeded(seed);
  const humans = entrants.flatMap((e, i) => (e.bot ? [] : [i]));
  for (let i = humans.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [humans[i], humans[j]] = [humans[j], humans[i]];
  }
  const line = [...entrants.flatMap((e, i) => (e.bot ? [i] : [])), ...humans];
  const entries = entrants.map((e, i): RacerEntry => {
    const { car, loadout } = setupOf(e.spec);
    return { id: e.id, def: car, grid: grid[line.indexOf(i)], loadout, drift: e.drift };
  });
  const teams = distinct(entrants.map(({ id, name, paint }) => ({ id, name, color: paint === null ? RIVALS.find((r) => r.id === id)!.color : paintOf(paint).color })));
  return { sim: new Simulation(track, entries, { laps: LAPS, countdown: COUNTDOWN_SECONDS, items: true, seed }), teams };
}

// ─── Комната ────────────────────────────────────────────────────────────

/** Место в комнате глазами всех. */
export type SeatView =
  | {
      kind: "human";
      name: string;
      car: CarId;
      ready: boolean;
      online: boolean;
      host: boolean;
      /** Время пути до сервера и обратно, мс. null — ещё не измерено. */
      ping: number | null;
    }
  | { kind: "bot"; name: string; car: CarId }
  | { kind: "free" };

/** lobby — собираемся, loading — у всех строится трасса, race — едем или смотрим итоги. */
export type RoomPhase = "lobby" | "loading" | "race";

/** Строка таблицы серии. */
export interface SeriesRow {
  name: string;
  bot: boolean;
  me: boolean;
  points: number;
  /** Место на каждом этапе. null — ехал бот вместо него. */
  places: (number | null)[];
}

export interface SeriesView {
  id: string;
  cup: CupId;
  /** Сколько этапов пройдено и сколько всего. */
  done: number;
  of: number;
  /** По местам. */
  rows: SeriesRow[];
}

export interface RoomView {
  code: string;
  quick: boolean;
  rules: RoomRules;
  phase: RoomPhase;
  seats: SeatView[];
  /** Какое место моё. */
  you: number;
  /** Текущий или последний заезд. */
  start: RaceStart | null;
  result: RaceResult | null;
  series: SeriesView | null;
  /** Через столько секунд следующий этап начнётся сам. null — ждём готовности. */
  next: number | null;
}

// ─── Итог ───────────────────────────────────────────────────────────────

export interface ResultRow {
  /** Место в комнате. */
  seat: number;
  name: string;
  bot: boolean;
  place: number;
  /** Целые миллисекунды. null — не доехал. */
  time: number | null;
  best: number | null;
  dnf: boolean;
  /** Очки за этап кубка. */
  points: number | null;
}

/** Что эта гонка изменила у меня. */
export interface Payout {
  reward: number;
  credits: number;
  rating: { now: number; change: number } | null;
}

export interface RaceResult {
  race: string;
  rows: ResultRow[];
  /** saving — база ещё не ответила, lost — записать так и не вышло. */
  state: "saving" | "saved" | "lost";
  /** null — ещё не записан. */
  mine: Payout | null;
  laps: LapLine[];
  shots: Shots;
  feats: Feats;
}

// ─── Сообщения ──────────────────────────────────────────────────────────

/** Почему в комнату не пустили. */
export type RoomRefusal =
  | "unauthorized"
  | "bad-request"
  | "not-found"
  | "full"
  /** Место занято этим же профилем в другом окне: можно забрать его себе. */
  | "elsewhere"
  /** Место забрали в другом окне. */
  | "taken"
  /** Профиль сейчас едет в другой комнате. */
  | "racing"
  | "old-rules"
  /** Хозяин отложил кубок: пройденные этапы сохранены. */
  | "later"
  /** Этот режим на сервере выключен. */
  | "off"
  | "busy";

/** Куда игрок хочет попасть. */
export type Door =
  | { to: "new"; rules: RoomRules }
  | { to: "code"; code: string }
  | { to: "quick" }
  /** Продолжить сохранённый кубок. */
  | { to: "series"; id: string };

export type FromPlayer =
  | {
      t: "hello";
      token: string;
      sim: number;
      proto: number;
      /** Номер вкладки: по нему сервер отличает возврат после обрыва от второго окна. */
      tab: string;
      door: Door;
      look: Look;
      /** Забрать место у другого окна. */
      takeover?: boolean;
    }
  | { t: "ready"; ready: boolean; look: Look }
  | { t: "rules"; rules: RoomRules }
  /** Трасса собрана, можно начинать отсчёт. */
  | { t: "loaded"; n: number }
  /** Остался на трассе один и не хочет доезжать. */
  | { t: "retire" }
  /** Отложить кубок: серия сохранена, комната закрывается. */
  | { t: "later" }
  /** Согласие ехать с ботами, пока людей не хватает. */
  | { t: "bots" }
  | { t: "ping"; at: number }
  | { t: "leave" };

/** События такта: взрывы, круги, попадания. cars — по номерам машин. */
export interface RaceNews {
  t: "news";
  tick: number;
  world: WorldEvent[];
  cars: SimEvent[][];
}

/** Очередь быстрой игры. */
export interface QueueView {
  /** Сколько человек ждут вместе со мной. */
  people: number;
  /** Сколько я уже жду, секунды. */
  waited: number;
  /** Можно ехать с ботами, не дожидаясь четвёртого. */
  offer: boolean;
  /** Сколько уже согласились. */
  agreed: number;
  mine: boolean;
}

export type FromServer =
  | ({ t: "room" } & RoomView)
  | ({ t: "queue" } & QueueView)
  | { t: "pong"; at: number }
  /** code — где профиль сейчас едет. */
  | { t: "no"; reason: RoomRefusal; code?: string }
  /** Остался один: через столько секунд заезд закончится. */
  | { t: "limit"; seconds: number }
  | RaceNews;

export const isCar = (id: unknown): boolean => CARS.some((c) => c.id === id);
