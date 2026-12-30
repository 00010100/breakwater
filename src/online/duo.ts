import { seeded } from "../game/ai/random";
import { type CarId, carOf } from "../game/content/cars";
import { distinct, type PaintId, paintOf } from "../game/content/paints";
import { type LevelId, type RivalDef, RIVALS, type TeamDef } from "../game/content/rivals";
import type { TrackId } from "../game/content/tracks";
import { loadoutOf } from "../game/content/upgrades";
import type { FrontId, TrapId } from "../game/content/weapons";
import { COUNTDOWN_SECONDS, LAPS } from "../game/match";
import type { RacerEntry } from "../game/sim/racer";
import { Simulation } from "../game/sim/sim";
import type { Track } from "../game/sim/track";
import type { SimEvent, WorldEvent } from "../game/sim/types";

// Гонка вдвоём: два игрока и два бота. Физику и попадания считает сервер.
// Здесь то, что игра и сервер обязаны понимать одинаково: кто на чём стоит
// на решётке и какие сообщения ходят. Нажатия и снимки описывает wire.ts.

export const HUMANS = 2;
/** Снимок уходит раз в столько тактов: 20 в секунду. */
export const SNAPSHOT_TICKS = 3;

/** На чём едет игрок. Улучшений нет: их знает только его собственный профиль. */
export interface DuoCar {
  car: CarId;
  paint: PaintId;
  front: FrontId;
  trap: TrapId;
}

export interface DuoPlayer extends DuoCar {
  name: string;
}

/** Условия одного заезда. */
export interface DuoStart {
  /** Номер заезда в комнате: по нему игра отличает реванш от повторного подключения. */
  n: number;
  track: TrackId;
  /** Сложность ботов. */
  level: LevelId;
  seed: number;
  players: DuoPlayer[];
}

/** Кого сажаем за руль ботов. */
export const DUO_BOTS: readonly RivalDef[] = RIVALS.slice(0, 2);

/** Собрать заезд. Сначала игроки, потом боты. Боты стартуют спереди, игроки сзади. */
export function buildDuo(track: Track, { seed, players }: DuoStart): { sim: Simulation; teams: TeamDef[] } {
  const { grid } = track.def;
  const swap = seeded(seed)() < 0.5 ? 1 : 0;
  const entries: RacerEntry[] = [
    ...players.map((p, i) => ({
      id: `p${i + 1}`,
      def: carOf(p.car),
      grid: grid[DUO_BOTS.length + (i ^ swap)],
      loadout: loadoutOf(p.front, p.trap),
    })),
    ...DUO_BOTS.map((b, i) => ({ id: b.id, def: carOf(b.car), grid: grid[i], loadout: loadoutOf(b.fight.front, b.fight.trap) })),
  ];
  const teams = distinct([
    ...players.map((p, i) => ({ id: `p${i + 1}`, name: p.name, color: paintOf(p.paint).color })),
    ...DUO_BOTS.map(({ id, name, color }) => ({ id, name, color })),
  ]);
  return { sim: new Simulation(track, entries, { laps: LAPS, countdown: COUNTDOWN_SECONDS, items: true, seed }), teams };
}

// ─── Сообщения ──────────────────────────────────────────────────────────

/** Место в комнате глазами обоих игроков. null — место свободно. */
export type DuoSeat = { name: string; ready: boolean; online: boolean } | null;

/** lobby — ждём готовности, loading — у обоих собирается трасса, race — едем или смотрим итоги. */
export type DuoPhase = "lobby" | "loading" | "race";

export interface DuoRoom {
  code: string;
  track: TrackId;
  /** Сложность ботов: её, как и трассу, выбрал тот, кто открыл комнату. */
  level: LevelId;
  phase: DuoPhase;
  seats: DuoSeat[];
  /** Какое место моё. */
  you: number;
  /** Ключ моего места: с ним возвращаются после обрыва связи. */
  key: string;
  /** Текущий или последний заезд. */
  start: DuoStart | null;
}

/** Почему в комнату не пустили. */
export type DuoRefusal = "unauthorized" | "bad-request" | "not-found" | "full" | "taken" | "old-rules" | "busy";

export type FromPlayer =
  | { t: "hello"; token: string; sim: number; room: string | null; key: string | null; track: TrackId; level: LevelId; car: DuoCar }
  /** Готов ехать. Машину можно сменить до старта. */
  | { t: "ready"; ready: boolean; car: DuoCar }
  /** Трасса собрана, можно начинать отсчёт. */
  | { t: "loaded"; n: number }
  | { t: "ping"; at: number }
  | { t: "leave" };

/** События такта: взрывы, круги, попадания. cars — по номерам машин. */
export interface DuoNews {
  t: "news";
  tick: number;
  world: WorldEvent[];
  cars: SimEvent[][];
}

export type FromServer =
  | ({ t: "room" } & DuoRoom)
  | { t: "pong"; at: number }
  | { t: "no"; reason: DuoRefusal }
  | DuoNews;
