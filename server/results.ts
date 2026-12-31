import type { TrackId } from "../src/game/content/tracks";
import { counted, fastest, type LapLine } from "../src/online/laps";
import type { Kit } from "../src/online/replay";
import type { Payout } from "../src/online/room";
import { roadPrint, SIM_VERSION } from "../src/online/rules";
import { type Db, type Queries, transaction } from "./db";
import { changeProfile } from "./profiles";
import { drainOutbox } from "./ratings";
import { type RaceRecord, type Series, standings } from "./room";

/** Одна машина в записи о гонке. */
export interface Participant {
  slot: number;
  account: string | null;
  bot: string | null;
  name: string;
  car: string;
  setup: object | null;
  place: number;
  time: number | null;
  dnf: boolean;
  substitute: boolean;
  stats: object | null;
  reward: number;
  laps: readonly LapLine[];
}

/** Состав, круги и рекорды гонки. Гонка в races уже закрыта в этой же транзакции. */
export async function writeParticipants(q: Queries, race: { id: string; track: TrackId; online: boolean; rules: string }, line: readonly Participant[]): Promise<void> {
  for (const p of line) {
    const best = fastest(p.laps);
    await q.query(
      `insert into race_participants (race_id, slot, account_id, bot, name, car, setup, place, time_ms, best_ms, dnf, substitute, stats, reward)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [race.id, p.slot, p.account, p.bot, p.name, p.car, p.setup, p.place, p.time, best, p.dnf, p.substitute, p.stats, p.reward],
    );
    for (const [i, lap] of p.laps.entries()) {
      await q.query("insert into laps (race_id, slot, lap_no, time_ms, valid, invalid_reason, returns) values ($1, $2, $3, $4, $5, $6, $7)", [
        race.id, p.slot, i + 1, lap.time, lap.void === null, lap.void, lap.returns,
      ]);
    }
    const record = counted(p.laps);
    if (p.account === null || record === null) continue;
    await q.query(
      `insert into best_results (account_id, track, mode, rules, time_ms, car, race_id) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (account_id, track, mode, rules) do update set time_ms = excluded.time_ms, car = excluded.car, race_id = excluded.race_id, at = now()
       where excluded.time_ms < best_results.time_ms`,
      [p.account, race.track, race.online ? "online" : "solo", race.rules, record, p.car, race.id],
    );
  }
}

type Head = Omit<RaceRecord, "rows" | "series">;

const HEAD = `insert into races (id, track, level, sim, round, cup, seed, setup, road, rated, mode, started_at, status)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, to_timestamp($12::float8 / 1000), $13)
  on conflict (id) do update set status = excluded.status, reason = null where races.status <> 'done' returning id`;

const headOf = ({ id, mode, code, rules, start, startedAt }: Head, road: string, status: string): unknown[] => [
  id, start.track, start.level, SIM_VERSION, start.stage && start.stage.number - 1, start.stage?.cup ?? null, start.seed,
  { code, own: rules.own, bots: rules.bots }, road, start.rated, mode, startedAt, status,
];

/** Записать сетевую гонку целиком: места, круги, деньги, рекорды и этап кубка. Повтор возвращает то же самое. */
export async function saveRace(db: Db, record: RaceRecord, kit: Kit): Promise<ReadonlyMap<string, Payout>> {
  const road = roadPrint(kit.track.def);
  await transaction(db, async (q) => {
    const { rowCount } = await q.query(HEAD, headOf(record, road, "done"));
    if (!rowCount) return;
    await q.query("update races set finished_at = now() where id = $1", [record.id]);
    const { start, rows } = record;
    await writeParticipants(
      q,
      { id: record.id, track: start.track, online: true, rules: `${SIM_VERSION}.${road}` },
      rows.map(({ entrant, place, time, dnf, laps, shots, feats, reward, account }): Participant => ({
        slot: entrant.seat,
        account,
        bot: entrant.bot ? entrant.id : null,
        name: entrant.name,
        car: entrant.spec.car,
        setup: entrant.spec,
        place,
        time,
        dnf,
        substitute: entrant.stands !== undefined,
        stats: entrant.bot ? null : { shots, feats },
        reward,
        laps: entrant.bot ? [] : laps,
      })),
    );
    const winner = record.series?.over ? winnerOf(record.series) : null;
    let prize: string | null = null;
    // Профили закрываем всегда в одном порядке: две гонки с теми же людьми не ждут друг друга вечно.
    const paid = rows.filter((r) => r.account !== null).sort((a, b) => a.account!.localeCompare(b.account!));
    for (const { account, place, dnf, laps } of paid) {
      if (dnf) continue;
      const best = counted(laps);
      await changeProfile(q, account!, { reason: record.mode, raceId: record.id }, (p) => {
        p.finishRace(place, start.track, best === null ? null : best / 1000);
        if (account === winner) prize = p.winCup(record.series!.cup);
      });
    }
    if (record.series) await writeSeries(q, record, record.series, prize);
    if (start.rated) await q.query("insert into outbox (type, payload) values ('rating', $1)", [{ race: record.id }]);
  });
  await drainOutbox(db);
  return payouts(db, record.id);
}

/** Кому достаётся ливрея: первому в таблице, если это человек и он сам проехал все этапы. */
function winnerOf({ entries }: Series): string | null {
  const [seat] = standings(entries);
  const entry = entries[seat];
  return entry && !entry.places.includes(null) ? entry.account : null;
}

/** Состояние серии после этапа. Прежние этапы не меняются: второй раз тот же номер база не примет. */
async function writeSeries(q: Queries, { id: race, code, rules, start, startedAt }: RaceRecord, series: NonNullable<RaceRecord["series"]>, prize: string | null): Promise<void> {
  const { id, cup, done, over, entries } = series;
  await q.query(
    `insert into cup_runs (id, cup, code, rules, sim, done, status, started_at, finished_at)
     values ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8::float8 / 1000), case when $7 = 'done' then now() end)
     on conflict (id) do update set done = excluded.done, status = excluded.status, code = excluded.code, updated_at = now(), finished_at = excluded.finished_at`,
    [id, cup, code, rules, SIM_VERSION, done, over ? "done" : "open", startedAt],
  );
  const order = standings(entries);
  for (const [seat, e] of entries.entries()) {
    if (!e) continue;
    const place = order.indexOf(seat) + 1;
    await q.query(
      `insert into cup_entries (run_id, seat, account_id, bot, name, points, places, place, prize) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (run_id, seat) do update set points = excluded.points, places = excluded.places, place = excluded.place, prize = excluded.prize`,
      [id, seat, e.account, e.bot, e.name, e.points, JSON.stringify(e.places), over ? place : null, over && place === 1 ? prize : null],
    );
  }
  await q.query("insert into cup_stages (run_id, stage_no, race_id) values ($1, $2, $3)", [id, start.stage!.number, race]);
}

/** Что гонка изменила у каждого. */
async function payouts(db: Queries, raceId: string): Promise<Map<string, Payout>> {
  const { rows } = await db.query<{ account_id: string; reward: number; credits: number; change: number | null; rating: number | null }>(
    `select p.account_id, p.reward, (f.data->>'credits')::int as credits, e.change, e.rating
     from race_participants p join profiles f on f.account_id = p.account_id
     left join rating_events e on e.race_id = p.race_id and e.account_id = p.account_id
     where p.race_id = $1 and p.account_id is not null`,
    [raceId],
  );
  return new Map(rows.map(({ account_id, reward, credits, change, rating }) => [account_id, { reward, credits, rating: change === null ? null : { now: rating!, change } }]));
}

/** Гонка началась. Если сервер упадёт, она останется в базе незаконченной и позже станет прерванной. */
export async function beginRace(db: Queries, head: Head, kit: Kit): Promise<void> {
  await db.query(HEAD, headOf(head, roadPrint(kit.track.def), "open"));
}

/** Сетевая гонка столько не длится: сервер, который её вёл, упал. Мест, денег и штрафа за неё нет. */
export async function abortLost(db: Queries): Promise<number> {
  const { rowCount } = await db.query(
    "update races set status = 'aborted', reason = 'server', finished_at = now() where status = 'open' and account_id is null and started_at < now() - interval '15 minutes'",
  );
  return rowCount ?? 0;
}

/** Через сколько секунд пробовать записать снова. Последнее значение повторяется. */
const RETRY_SECONDS = [1, 3, 10, 30, 60];
const TRIES = 20;

/** Записать, сколько бы раз база ни отказала. Пока не записано, игроки видят «Зберігаємо результат…». */
export async function keepSaving<T>(work: () => Promise<T>, wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000).unref())): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await work();
    } catch (error) {
      console.error(`Итог не записался, попытка ${tries + 1}:`, (error as Error).message);
      if (tries + 1 >= TRIES) throw error;
      await wait(RETRY_SECONDS[Math.min(tries, RETRY_SECONDS.length - 1)]);
    }
  }
}
