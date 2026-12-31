import type { ProfileData } from "../src/app/profile";
import { Profile } from "../src/app/profile";
import type { CarId } from "../src/game/content/cars";
import type { CupId } from "../src/game/content/cups";
import { type LevelId, PLAYER, RIVALS } from "../src/game/content/rivals";
import type { TrackId } from "../src/game/content/tracks";
import { type Feats, noFeats, noShots, type Shots } from "../src/game/shots";
import type { LapLine, Void } from "../src/online/laps";
import type { ArchiveLine, BoardLine, Leaderboard, ProfileGist, RaceDetails, RaceFilter, RaceLine, RaceMode, RacePage, SeriesLine } from "../src/online/protocol";
import type { RoomRules } from "../src/online/room";
import { roadPrint, SIM_VERSION } from "../src/online/rules";
import { type Db, type Queries, transaction } from "./db";
import { Refused } from "./errors";
import { kitOf } from "./jobs";
import { SEASON } from "./ratings";
import { type Entry, type Series, seriesView } from "./room";

const PAGE = 20;
const BOARD = 50;

interface LineRow {
  id: string;
  at: Date;
  mode: RaceMode;
  track: TrackId;
  level: LevelId;
  sim: number;
  car: CarId;
  place: number;
  time_ms: number | null;
  best_ms: number | null;
  dnf: boolean;
  reward: number;
  round: number | null;
  cup: CupId | null;
  change: number | null;
  people: string[];
}

const LINE = `p.race_id as id, p.at, g.mode, g.track, g.level, g.sim, p.car, p.place, p.time_ms, p.best_ms, p.dnf, p.reward, g.round, g.cup, e.change,
  array(select o.name from race_participants o where o.race_id = p.race_id and o.account_id is not null and o.account_id <> p.account_id order by o.place) as people
  from race_participants p join races g on g.id = p.race_id
  left join rating_events e on e.race_id = p.race_id and e.account_id = p.account_id`;

const toLine = ({ id, at, mode, track, level, car, place, time_ms, best_ms, dnf, reward, round, cup, change, people }: LineRow): RaceLine => ({
  id, at: at.getTime(), mode, track, level, car, place, time: time_ms, best: best_ms, dnf, reward, stage: cup === null || round === null ? null : { cup, number: round + 1 }, rating: change, people,
});

/** Отметка «читать дальше»: время и номер последней строки. По времени одному нельзя, две гонки могли кончиться вместе. */
const cursorOf = ({ at, id }: RaceLine): string => `${at}_${id}`;

/** Мои гонки, новые сверху. */
export async function readRaces(db: Queries, accountId: string, filter: RaceFilter, before?: string): Promise<RacePage> {
  const [time, id] = before?.split("_") ?? [null, null];
  const { rows } = await db.query<LineRow>(
    `select ${LINE} where p.account_id = $1
       and ($2::float8 is null or (date_trunc('milliseconds', p.at), p.race_id) < (to_timestamp($2::float8 / 1000), $3::uuid))
       and ($4::text is null or g.mode = $4) and ($5::text is null or g.track = $5) and ($6::text is null or p.car = $6)
       and ($7::text is null or g.level = $7) and ($8::text is null or g.cup = $8)
     order by date_trunc('milliseconds', p.at) desc, p.race_id desc limit ${PAGE + 1}`,
    [accountId, time, id, filter.mode ?? null, filter.track ?? null, filter.car ?? null, filter.level ?? null, filter.cup ?? null],
  );
  const lines = rows.slice(0, PAGE).map(toLine);
  return { rows: lines, next: rows.length > PAGE ? cursorOf(lines.at(-1)!) : null };
}

const botName = (id: string): string => RIVALS.find((r) => r.id === id)?.name ?? id;

/** Подробности гонки. Видит их только тот, кто в ней ехал. */
export async function readRace(db: Queries, accountId: string, raceId: string): Promise<RaceDetails> {
  const mine = await db.query<LineRow & { slot: number; stats: { shots: Shots; feats: Feats } | null }>(
    `select p.slot, p.stats, ${LINE} where p.account_id = $1 and p.race_id = $2`,
    [accountId, raceId],
  );
  if (mine.rows.length === 0) throw new Refused("not-found");
  const [row] = mine.rows;
  const table = await db.query<{ name: string; bot: string | null; me: boolean; car: string; place: number; time_ms: number | null; best_ms: number | null; substitute: boolean }>(
    "select name, bot, coalesce(account_id = $2, false) as me, car, place, time_ms, best_ms, substitute from race_participants where race_id = $1 order by place",
    [raceId, accountId],
  );
  const laps = await db.query<{ time_ms: number; invalid_reason: Void | null; returns: number }>(
    "select time_ms, invalid_reason, returns from laps where race_id = $1 and slot = $2 order by lap_no",
    [raceId, row.slot],
  );
  return {
    ...toLine(row),
    table: table.rows.map(({ bot, time_ms, best_ms, name, ...r }) => ({ ...r, name: bot === null ? name : botName(bot), bot: bot !== null, time: time_ms, best: best_ms })),
    laps: laps.rows.map((l): LapLine => ({ time: l.time_ms, void: l.invalid_reason, returns: l.returns })),
    // Чего в записи нет, того тогда ещё не считали.
    shots: row.stats && { ...noShots(), ...row.stats.shots },
    feats: row.stats && { ...noFeats(), ...row.stats.feats },
    old: row.sim !== SIM_VERSION,
  };
}

// ─── Сетевые кубки ──────────────────────────────────────────────────────

interface RunRow {
  id: string;
  cup: CupId;
  code: string;
  rules: RoomRules;
  done: number;
  status: "open" | "done";
  updated_at: Date;
}

type EntryRow = { run_id: string; seat: number; account_id: string | null } & Pick<Entry, "bot" | "name" | "points" | "places">;

async function entriesOf(db: Queries, ids: readonly string[]): Promise<Map<string, (Entry | null)[]>> {
  const { rows } = await db.query<EntryRow>("select run_id, seat, account_id, bot, name, points, places from cup_entries where run_id = any($1) order by seat", [ids]);
  const out = new Map(ids.map((id): [string, (Entry | null)[]] => [id, [null, null, null, null]]));
  for (const { run_id, seat, account_id, ...entry } of rows) out.get(run_id)![seat] = { account: account_id, ...entry };
  return out;
}

/** Мои сетевые кубки: open — только начатые. */
export async function readSeries(db: Queries, accountId: string, open = false): Promise<SeriesLine[]> {
  const { rows } = await db.query<RunRow>(
    `select r.id, r.cup, r.code, r.rules, r.done, r.status, r.updated_at from cup_runs r join cup_entries e on e.run_id = r.id
     where e.account_id = $1 and (r.status = 'open' or not $2) order by r.updated_at desc limit 50`,
    [accountId, open],
  );
  const entries = await entriesOf(db, rows.map((r) => r.id));
  return rows.map(({ id, cup, code, rules, done, status, updated_at }): SeriesLine => {
    const all = entries.get(id)!;
    const { of, rows: table } = seriesView({ id, cup, done, entries: all }, all.findIndex((e) => e?.account === accountId));
    return { id, cup, code, rules, done, of, over: status === "done", at: updated_at.getTime(), rows: table };
  });
}

/** Открыть сохранённую серию. Продолжить её могут только те, кто в ней ехал. */
export async function loadSeries(db: Queries, accountId: string, id: string): Promise<{ code: string; rules: RoomRules; series: Series } | null> {
  const { rows } = await db.query<RunRow>(
    "select r.* from cup_runs r join cup_entries e on e.run_id = r.id where r.id = $1 and e.account_id = $2 and r.status = 'open'",
    [id, accountId],
  );
  if (rows.length === 0) return null;
  const [{ cup, done, code, rules }] = rows;
  return { code, rules, series: { id, cup, done, entries: (await entriesOf(db, [id])).get(id)! } };
}

/** Открытая серия по коду комнаты: ссылка работает и после перерыва. */
export async function seriesByCode(db: Queries, accountId: string, code: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    "select r.id from cup_runs r join cup_entries e on e.run_id = r.id where r.code = $1 and e.account_id = $2 and r.status = 'open' order by r.updated_at desc limit 1",
    [code, accountId],
  );
  return rows[0]?.id ?? null;
}

// ─── Лучшие ─────────────────────────────────────────────────────────────

const boardOf = (rows: readonly (BoardLine & { value: number })[]): Leaderboard => ({
  rows: rows.filter((r) => r.place <= BOARD).slice(0, BOARD),
  mine: rows.find((r) => r.me && r.place > BOARD) ?? null,
});

export async function ratingBoard(db: Queries, accountId: string): Promise<Leaderboard> {
  const { rows } = await db.query<BoardLine>(
    `select * from (
       select rank() over (order by r.rating desc)::int as place, a.name, r.account_id = $2 as me, r.rating as value, r.races::text as note
       from ratings r join accounts a on a.id = r.account_id where r.season = $1 and a.merged_into is null
     ) t where place <= ${BOARD} or me order by place, name`,
    [SEASON, accountId],
  );
  return boardOf(rows);
}

/** Лучшие зачётные круги трассы на нынешних правилах: с ботами и в сети вместе. */
export async function lapBoard(db: Queries, accountId: string, track: TrackId): Promise<Leaderboard> {
  const rules = `${SIM_VERSION}.${roadPrint((await kitOf(track)).track.def)}`;
  const { rows } = await db.query<BoardLine>(
    `select * from (
       select rank() over (order by b.time_ms)::int as place, a.name, b.account_id = $3 as me, b.time_ms as value, b.car as note
       from (select distinct on (account_id) account_id, time_ms, car from best_results where track = $1 and rules = $2 order by account_id, time_ms) b
       join accounts a on a.id = b.account_id where a.merged_into is null
     ) t where place <= ${BOARD} or me order by place, name`,
    [track, rules, accountId],
  );
  return boardOf(rows);
}

// ─── Архив и объединение профилей ───────────────────────────────────────

export const gistOf = (name: string, data: ProfileData): ProfileGist => ({ name, credits: data.credits, races: data.races, cars: Object.keys(data.cars).length });

/** Больше копий на профиль не храним. */
const ARCHIVES = 5;

const toArchive = ({ id, created_at, data }: { id: string; created_at: Date; data: unknown }): ArchiveLine => {
  const profile = Profile.of(data).data;
  return { id, at: created_at.getTime(), ...gistOf(PLAYER.name, profile), best: profile.best, cups: profile.cupsDone };
};

export async function readArchives(db: Queries, accountId: string): Promise<ArchiveLine[]> {
  const { rows } = await db.query<{ id: string; created_at: Date; data: unknown }>("select id, created_at, data from archives where account_id = $1 order by created_at desc", [accountId]);
  return rows.map(toArchive);
}

/** Сохранить прогресс браузера на память. Ни денег, ни рейтинга он не добавляет. */
export const archive = (db: Db, accountId: string, raw: unknown): Promise<ArchiveLine[]> =>
  transaction(db, async (q) => {
    const { data } = Profile.of(raw);
    await q.query("select 1 from accounts where id = $1 for update", [accountId]);
    // Тот же самый прогресс второй раз не копим.
    await q.query("delete from archives where account_id = $1 and data = $2::jsonb", [accountId, data]);
    const { rows } = await q.query<{ n: number }>("select count(*)::int as n from archives where account_id = $1", [accountId]);
    if (rows[0].n >= ARCHIVES) throw new Refused("refused");
    await q.query("insert into archives (account_id, data) values ($1, $2)", [accountId, data]);
    return readArchives(q, accountId);
  });

/** Два профиля стали одним: гонки, рекорды и сетевые кубки переходят к оставшемуся. Деньги не складываются. */
export async function mergeHistory(q: Queries, goes: string, stays: string): Promise<void> {
  const both = [goes, stays];
  // В одной гонке могли ехать оба: там остаётся строка оставшегося.
  await q.query(
    `update race_participants p set account_id = $2 where account_id = $1
       and not exists (select 1 from race_participants o where o.race_id = p.race_id and o.account_id = $2)`,
    both,
  );
  await q.query(
    `update cup_entries e set account_id = $2 where account_id = $1
       and not exists (select 1 from cup_entries o where o.run_id = e.run_id and o.account_id = $2)`,
    both,
  );
  await q.query(
    `insert into best_results (account_id, track, mode, rules, time_ms, car, race_id, at)
     select $2, track, mode, rules, time_ms, car, race_id, at from best_results where account_id = $1
     on conflict (account_id, track, mode, rules) do update set time_ms = excluded.time_ms, car = excluded.car, race_id = excluded.race_id, at = excluded.at
     where excluded.time_ms < best_results.time_ms`,
    both,
  );
  await q.query("delete from best_results where account_id = $1", [goes]);
  await q.query("update archives set account_id = $2 where account_id = $1", both);
}
