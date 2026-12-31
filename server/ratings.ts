import { type Db, type Queries, transaction } from "./db";

/** Текущий сезон. Новый начнёт всех заново, прежние строки останутся. */
export const SEASON = 1;
export const START_RATING = 1000;
/** Больше этого за одну гонку рейтинг не меняется. */
const SWING = 32;

/** Сколько получает каждый. Гонка четырёх — это шесть дуэлей: каждый с каждым. */
export function ratingChanges(line: readonly { rating: number; place: number }[]): number[] {
  return line.map((me, i) => {
    const total = line.reduce((sum, other, j) => {
      if (i === j) return sum;
      const expected = 1 / (1 + 10 ** ((other.rating - me.rating) / 400));
      const score = me.place < other.place ? 1 : me.place > other.place ? 0 : 0.5;
      return sum + score - expected;
    }, 0);
    return Math.round((SWING * total) / (line.length - 1));
  });
}

export async function ratingOf(db: Queries, accountId: string): Promise<number> {
  const { rows } = await db.query<{ rating: number }>("select rating from ratings where season = $1 and account_id = $2", [SEASON, accountId]);
  return rows[0]?.rating ?? START_RATING;
}

/** Посчитать рейтинг за гонку. Второй раз та же гонка ничего не меняет. */
async function rate(q: Queries, raceId: string): Promise<void> {
  // Одна гонка за раз: иначе две соседние прочитали бы один и тот же прежний рейтинг.
  await q.query("select pg_advisory_xact_lock(7008)");
  const { rowCount } = await q.query("select 1 from rating_events where race_id = $1 limit 1", [raceId]);
  if (rowCount) return;
  const { rows } = await q.query<{ account_id: string; place: number; dnf: boolean; rating: number }>(
    `select p.account_id, p.place, p.dnf, coalesce(r.rating, $2) as rating
     from race_participants p join races g on g.id = p.race_id
     left join ratings r on r.account_id = p.account_id and r.season = $3
     where p.race_id = $1 and g.rated and p.account_id is not null order by p.place`,
    [raceId, START_RATING, SEASON],
  );
  // Кто не доехал, все на одном месте: между собой они не соревновались.
  const changes = ratingChanges(rows.map(({ rating, place, dnf }) => ({ rating, place: dnf ? rows.length : place })));
  for (const [i, { account_id, rating }] of rows.entries()) {
    const next = Math.max(0, rating + changes[i]);
    await q.query(
      `insert into ratings (season, account_id, rating, races) values ($1, $2, $3, 1)
       on conflict (season, account_id) do update set rating = excluded.rating, races = ratings.races + 1, updated_at = now()`,
      [SEASON, account_id, next],
    );
    await q.query("insert into rating_events (race_id, account_id, season, change, rating) values ($1, $2, $3, $4, $5)", [raceId, account_id, SEASON, next - rating, next]);
  }
}

/** Доделать отложенное. Каждое событие в своей транзакции: одно сбойное не держит остальные. */
export async function drainOutbox(db: Db): Promise<number> {
  let done = 0;
  for (let after = 0; ; ) {
    const id = await transaction(db, async (q) => {
      const { rows } = await q.query<{ id: string; type: string; payload: { race: string } }>(
        "select id, type, payload from outbox where done_at is null and id > $1 and attempts < 20 order by id limit 1 for update skip locked",
        [after],
      );
      if (rows.length === 0) return null;
      const [event] = rows;
      await q.query("savepoint event");
      try {
        if (event.type === "rating") await rate(q, event.payload.race);
        await q.query("update outbox set done_at = now(), attempts = attempts + 1 where id = $1", [event.id]);
        done += 1;
      } catch (error) {
        console.error("Отложенное событие:", (error as Error).message);
        await q.query("rollback to savepoint event");
        await q.query("update outbox set attempts = attempts + 1 where id = $1", [event.id]);
      }
      return Number(event.id);
    });
    if (id === null) return done;
    after = id;
  }
}
