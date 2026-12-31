// Сколько комнат тянет этот сервер: npm run load, числа комнат через пробел.
// На сервере с Dokku: dokku run breakwater node dist-server/load.js
// Комнаты и физика настоящие, игроков заменяет запись нажатий. База и сеть не
// участвуют, поэтому прогресс и начатые гонки не меняются. Живые заезды в это
// время делят процессор с замером, так что запускать лучше, когда никто не играет.
import { availableParallelism, cpus } from "node:os";
import { Bot } from "../../src/game/ai/bot";
import { seeded } from "../../src/game/ai/random";
import { AUTOPILOT, type BotFight } from "../../src/game/content/rivals";
import { type TrackId, TRACKS } from "../../src/game/content/tracks";
import { SIM_DT } from "../../src/game/sim/sim";
import { type Commands, createCommands } from "../../src/game/sim/types";
import { type Entrant, equalSpec, type FromServer, type Look, type RaceStart, SEATS, SNAPSHOT_TICKS } from "../../src/online/room";
import { packInputs } from "../../src/online/wire";
import { loadKits, readyKit } from "../jobs";
import { LiveRace } from "../liveRace";
import { type Line, type Load, type Room, Rooms } from "../rooms";

/** Сколько секунд едет каждая ступень. Первые секунды уходят на отсчёт и разгон, в замер они не входят. */
const RIDE_SECONDS = 14;
const WARM_SECONDS = 6;
/** Нажатия уходят вперёд на столько тактов, как у игрока с обычной связью. */
const AHEAD_TICKS = 6;
/** Дальше этого гонка заметно запаздывает: такт не укладывается в свой 1/60 с. */
const LATE_MS = SIM_DT * 1000;
const FIGHT: BotFight = { front: "rocket", trap: "oil", aim: 0.6, straightOnly: false, reserve: 0, tail: 1, recharge: 0, notice: 0.9 };
const LOOKS: readonly Look[] = (["shershen", "skat", "buksyr", "kashalot"] as const).map((car) => ({ car, paint: "yellow", front: "rocket", trap: "oil", drift: false }));

const steps = process.argv.slice(2).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const STEPS = steps.length > 0 ? steps : [1, 5, 10, 20, 30];

/** Что нажимали четверо за время ступени: письма по порядку для каждого места. */
function tapeOf(track: TrackId): Uint8Array<ArrayBuffer>[][] {
  const kit = readyKit(track);
  const entrants = LOOKS.map((look, seat): Entrant => ({ id: `p${seat + 1}`, seat, name: `${seat + 1}`, bot: false, paint: look.paint, spec: equalSpec(look), drift: false }));
  const start: RaceStart = { n: 1, race: "", track, level: "normal", seed: 5, entrants, rated: false, own: false, stage: null };
  const live = new LiveRace(kit, start);
  const drivers = LOOKS.map((_, i) => new Bot(kit.routes, AUTOPILOT, seeded(i), FIGHT));
  const pressed: Commands[][] = LOOKS.map(() => []);
  for (let tick = 1; tick <= RIDE_SECONDS / SIM_DT + AHEAD_TICKS; tick++) {
    drivers.forEach((d, seat) => {
      const c = createCommands();
      if (live.sim.countdown === 0) d.drive(live.sim.racers[seat], live.sim.racers, c, live.sim.field);
      pressed[seat].push(c);
      live.press(seat, tick, [c]);
    });
    live.step();
  }
  live.dispose();
  return pressed.map((all) => Array.from({ length: Math.floor(all.length / SNAPSHOT_TICKS) }, (_, i) => packInputs(1 + i * SNAPSHOT_TICKS, all.slice(i * SNAPSHOT_TICKS, (i + 1) * SNAPSHOT_TICKS))));
}

/** Игрок без экрана: считает, что ему прислали. */
class Player implements Line {
  bytes = 0;
  /** Промежутки между снимками, мс. */
  readonly gaps: number[] = [];
  private last = 0;
  counting = false;
  n = 0;

  say(message: FromServer): void {
    if (message.t === "room" && message.start) this.n = message.start.n;
    if (this.counting) this.bytes += Buffer.byteLength(JSON.stringify(message));
  }

  shot(bytes: Uint8Array): void {
    const now = performance.now();
    if (this.counting) {
      this.bytes += bytes.length;
      if (this.last > 0) this.gaps.push(now - this.last);
    }
    this.last = now;
  }

  hangUp(): void {}
}

const share = (values: number[], at: number): number => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))] ?? 0;
const ms = (v: number): string => v.toFixed(v < 10 ? 2 : 1).replace(".", ",");

async function ride(count: number, tapes: ReadonlyMap<TrackId, Uint8Array<ArrayBuffer>[][]>): Promise<{ load: Load; cpu: number; traffic: number; gap: number }> {
  const rooms = new Rooms({ kit: readyKit, begin: () => undefined, save: async () => new Map() }, Infinity);
  const tables: { room: Room; track: TrackId; players: Player[] }[] = [];
  for (let i = 0; i < count; i++) {
    const { id: track } = TRACKS[i % TRACKS.length];
    const now = performance.now();
    const room = rooms.open({ track, cup: null, bots: true, level: "normal", own: false }, now);
    if (!room) throw new Error("Больше комнат сервер не открывает");
    // Половина комнат с ботами: бот стоит процессору дороже, чем письма человека.
    const players = Array.from({ length: i % 2 === 0 ? 2 : SEATS }, () => new Player());
    players.forEach((p, seat) => room.enter({ account: `${i}:${seat}`, name: `${seat + 1}`, tab: `${i}:${seat}`, look: LOOKS[seat], garage: equalSpec(LOOKS[seat]) }, p, now));
    players.forEach((_, seat) => room.ready(seat, true, LOOKS[seat], equalSpec(LOOKS[seat]), now));
    players.forEach((p, seat) => room.loaded(seat, p.n, now));
    tables.push({ room, track, players });
    // Настоящие комнаты начинают вразнобой.
    await new Promise((done) => setTimeout(done, 3));
  }
  const from = performance.now();
  let letter = 0;
  const post = setInterval(() => {
    for (const due = (performance.now() - from) / 1000 / (SNAPSHOT_TICKS * SIM_DT) + AHEAD_TICKS / SNAPSHOT_TICKS; letter < due; letter++)
      for (const { room, track, players } of tables) players.forEach((_, seat) => {
        const bytes = tapes.get(track)![seat][letter];
        if (bytes) room.press(seat, bytes);
      });
  }, 10);
  const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));
  await wait(WARM_SECONDS);
  rooms.forget();
  const all = tables.flatMap((t) => t.players);
  for (const p of all) p.counting = true;
  const busy = process.cpuUsage();
  const seconds = RIDE_SECONDS - WARM_SECONDS;
  await wait(seconds);
  const spent = process.cpuUsage(busy);
  const { load } = rooms;
  clearInterval(post);
  rooms.close();
  return {
    load,
    cpu: (spent.user + spent.system) / 1e6 / seconds,
    traffic: all.reduce((sum, p) => sum + p.bytes, 0) / all.length / seconds / 1024,
    gap: share(all.flatMap((p) => p.gaps), 0.99),
  };
}

await loadKits();
const tapes = new Map(TRACKS.map(({ id }) => [id, tapeOf(id)]));
console.log(`${cpus()[0]?.model.trim() ?? "Процессор"}, ядер ${availableParallelism()}. Комнаты считает одно.\n`);
console.log("| Комнат | Проход по комнатам, 95 % / 99 % / худший, мс | Опоздание такта, 95 % / 99 %, мс | Между снимками, 99 %, мс | Ядро занято | К игроку, КБ/с |");
console.log("|---|---|---|---|---|---|");
for (const count of STEPS) {
  const { load, cpu, traffic, gap } = await ride(count, tapes);
  console.log(`| ${count} | ${ms(load.p95)} / ${ms(load.p99)} / ${ms(load.worst)} | ${ms(load.late95)} / ${ms(load.late99)} | ${ms(gap)} | ${Math.round(cpu * 100)} % | ${ms(traffic)} |`);
  if (load.late99 > LATE_MS) {
    console.log(`\nНа ${count} комнатах такты опаздывают больше чем на 1/60 с. Предел этого процессора ниже.`);
    break;
  }
}
process.exit(0);
