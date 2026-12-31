import { NetRace, type RivalView } from "../../src/app/online/netRace";
import { Bot } from "../../src/game/ai/bot";
import { seeded } from "../../src/game/ai/random";
import type { BotFight } from "../../src/game/content/rivals";
import { AUTOPILOT } from "../../src/game/content/rivals";
import { FixedStepLoop } from "../../src/game/sim/loop";
import { SIM_DT } from "../../src/game/sim/sim";
import { createCommands } from "../../src/game/sim/types";
import type { RaceStart } from "../../src/online/room";
import { SNAPSHOT_TICKS } from "../../src/online/room";
import type { Kit } from "../../src/online/replay";
import { unpackInputs } from "../../src/online/wire";
import { LiveRace } from "../liveRace";

// Сеть с задержкой в придуманном времени: сервер, две игры и провода между
// ними. Полторы минуты гонки проходят за секунды, и каждый прогон одинаков.

const FIGHT: BotFight = { front: "rocket", trap: "oil", aim: 0.6, straightOnly: false, reserve: 0, tail: 1, recharge: 0, notice: 0.9 };

/** Провод в одну сторону: письма приходят по порядку, как в TCP. */
class Cable {
  /** Связи нет: письма ждут в очереди, как при провале мобильной сети. */
  down = false;
  private readonly mail: { at: number; open: () => void }[] = [];
  private readonly delay: number;
  private readonly jitter: number;
  private readonly random: () => number;
  private last = 0;

  /** Какая доля пакетов теряется. TCP присылает их снова, и всё следующее ждёт за ними. */
  private readonly loss: number;

  constructor(delay: number, jitter: number, loss: number, random: () => number) {
    this.delay = delay;
    this.jitter = jitter;
    this.loss = loss;
    this.random = random;
  }

  send(now: number, open: () => void): void {
    // Повтор приходит через путь туда и обратно и ещё немного.
    const again = this.random() < this.loss ? 2 * this.delay + 30 : 0;
    this.last = Math.max(this.last, now + this.delay + this.random() * this.jitter + again);
    this.mail.push({ at: this.last, open });
  }

  deliver(now: number): void {
    if (this.down) return;
    while (this.mail.length > 0 && this.mail[0].at <= now) this.mail.shift()!.open();
  }

  /** Соединение разорвано: всё, что было в пути, пропало. */
  cut(): void {
    this.mail.length = 0;
  }
}

/** Игра одного игрока: рисует кадры и водит машину ботом, который видит только её экран. */
export class Screen {
  readonly race: NetRace;
  readonly up: Cable;
  readonly down: Cable;
  /** Руки на руле. */
  driving = true;
  readonly own: number[] = [];
  /** На сколько метров соперники на экране не там, где они были на сервере в этот же такт. */
  readonly rivals: number[] = [];
  /** Рывок картинки между соседними кадрами, метры. */
  readonly jerks: { own: number[]; rivals: number[] } = { own: [], rivals: [] };
  readonly seat: number;
  private readonly bot: Bot;
  private readonly loop: FixedStepLoop;
  private prev: { x: number; y: number }[] = [];
  private drawn: { x: number; y: number }[][] = [];

  constructor(kit: Kit, start: RaceStart, seat: number, live: LiveRace, now: () => number, net: { rtt: number; jitter: number; loss: number; view: RivalView; pace: number; keys: boolean }) {
    this.seat = seat;
    const random = seeded(100 + seat);
    this.up = new Cable(net.rtt / 2, net.jitter, net.loss, random);
    this.down = new Cable(net.rtt / 2, net.jitter, net.loss, random);
    this.race = new NetRace(kit.track, start, seat, (bytes) =>
      this.up.send(now(), () => {
        const { first, commands } = unpackInputs(bytes)!;
        live.press(seat, first, commands);
      }),
    );
    this.race.delay = net.rtt / 1000;
    this.race.view = net.view;
    this.bot = new Bot(kit.routes, { ...AUTOPILOT, pace: net.pace }, seeded(200 + seat), FIGHT);
    const commands = createCommands();
    this.loop = new FixedStepLoop(() => {
      const { race } = this;
      const count = race.stats.snapshots;
      race.settle();
      if (race.stats.snapshots > count && race.sim.countdown === 0) this.own.push(race.stats.own);
      this.prev = race.sim.racers.map((r) => ({ x: r.car.x, y: r.car.y }));
      if (race.sim.countdown === 0 && race.player.race.finish === null) this.bot.drive(race.player, race.sim.racers, commands, race.sim.field);
      // С клавиатуры руль бывает только прямо или до упора: угадать такого соперника труднее всего.
      if (net.keys) commands.steer = Math.abs(commands.steer) < 0.3 ? 0 : Math.sign(commands.steer);
      race.step(this.driving ? commands : null);
    });
  }

  /** Кадр. Возвращает, где машины нарисованы и какому моменту сервера это соответствует. */
  frame(seconds: number): { at: number; cars: { x: number; y: number }[] } {
    const { race } = this;
    const alpha = this.loop.advance(seconds * race.rate);
    race.ease(seconds, alpha);
    const cars = race.sim.racers.map(({ car }, i) => {
      const a = this.prev[i] ?? car;
      return { x: a.x + (car.x - a.x) * alpha + race.nudges[i].x, y: a.y + (car.y - a.y) * alpha + race.nudges[i].y };
    });
    this.drawn.push(cars);
    if (this.drawn.length > 3) this.drawn.shift();
    if (this.drawn.length === 3 && race.sim.countdown === 0) {
      const [a, b, c] = this.drawn;
      cars.forEach((_, i) => {
        // Второй шаг против первого: на ровном ходу они почти одинаковы.
        const jerk = Math.hypot(c[i].x - 2 * b[i].x + a[i].x, c[i].y - 2 * b[i].y + a[i].y);
        (i === this.seat ? this.jerks.own : this.jerks.rivals).push(jerk);
      });
    }
    return { at: race.sim.tick - 1 + alpha, cars };
  }
}

export interface NetOptions {
  rtt: number;
  jitter?: number;
  /** Доля потерянных пакетов. */
  loss?: number;
  view?: RivalView;
  /** Рулят клавишами, а не плавно. */
  keys?: boolean;
  /** Сколько секунд едем. По умолчанию до финиша обоих. */
  seconds?: number;
  /** Вызывается каждые 1/60 с: можно оборвать связь или убрать руки с руля. */
  meanwhile?: (t: number, screens: Screen[], live: LiveRace) => void;
}

/** Проехать сетевую гонку целиком. Люди сидят на первых местах. */
export function rideNet(kit: Kit, start: RaceStart, { rtt, jitter = rtt * 0.1, loss = 0, view = "now", keys = false, seconds = 200, meanwhile }: NetOptions) {
  const live = new LiveRace(kit, start);
  const truth: { x: number; y: number }[][] = [];
  let now = 0;
  const people = start.entrants.filter((e) => !e.bot);
  const screens = people.map((_, seat) => new Screen(kit, start, seat, live, () => now, { rtt, jitter, loss, view, pace: 0.72 - 0.04 * seat, keys }));
  const step = SIM_DT * 1000;
  const waiting: { screen: Screen; at: number; cars: { x: number; y: number }[] }[] = [];
  let bytes = 0;
  while (now < seconds * 1000 && !live.settled) {
    now += step;
    for (const s of screens) s.up.deliver(now);
    const news = live.step();
    truth[live.sim.tick] = live.sim.racers.map((r) => ({ x: r.car.x, y: r.car.y }));
    if (news) for (const s of screens) s.down.send(now, () => s.race.hear(news));
    if (live.sim.tick % SNAPSHOT_TICKS === 0) {
      live.snapshots().forEach((shot, i) => {
        if (!shot) return;
        bytes += i === 0 ? shot.length : 0;
        screens[i].down.send(now, () => screens[i].race.receive(shot));
      });
    }
    for (const s of screens) {
      s.down.deliver(now);
      waiting.push({ screen: s, ...s.frame(SIM_DT) });
    }
    meanwhile?.(now / 1000, screens, live);
    // Экран впереди сервера: сверяем кадр, когда сервер дойдёт до того же такта.
    for (let i = waiting.length - 1; i >= 0; i--) {
      const { screen, at, cars } = waiting[i];
      const [a, b] = [truth[Math.floor(at)], truth[Math.floor(at) + 1]];
      if (!a || !b) {
        if (at < live.sim.tick) waiting.splice(i, 1);
        continue;
      }
      waiting.splice(i, 1);
      if (screen.race.sim.countdown > 0) continue;
      const t = at - Math.floor(at);
      cars.forEach((c, k) => {
        if (k !== screen.seat) screen.rivals.push(Math.hypot(c.x - a[k].x - (b[k].x - a[k].x) * t, c.y - a[k].y - (b[k].y - a[k].y) * t));
      });
    }
  }
  return { live, screens, bytes, seconds: now / 1000 };
}

export const percentile = (values: readonly number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
};
