import { beforeAll, describe, expect, it } from "vitest";
import { Bot } from "../../src/game/ai/bot";
import { seeded } from "../../src/game/ai/random";
import { AUTOPILOT } from "../../src/game/content/rivals";
import { loadPhysics, SIM_DT } from "../../src/game/sim/sim";
import { createCommands } from "../../src/game/sim/types";
import { buildRace } from "../../src/online/room";
import { MAX_BATCH, packInputs, readHead, StateReader, StateWriter, unpackInputs } from "../../src/online/wire";
import { TRACK_KITS } from "../../tests/helpers";
import { LiveRace } from "../liveRace";
import { raceOf } from "./lineup";
import { percentile, rideNet } from "./wire";

beforeAll(loadPhysics);

const start = raceOf;
const orderOf = (race: { sim: LiveRace["sim"] }) => race.sim.order.map((r) => `${r.id} ${r.race.finish?.toFixed(3) ?? "едет"}`);

describe("снимок заезда", () => {
  it("восстанавливает машины, бой и круги: дальше обе гонки идут одинаково", () => {
    for (const kit of TRACK_KITS) {
      const live = new LiveRace(kit, start(kit.id));
      const drivers = [0, 1].map((i) => new Bot(kit.routes, AUTOPILOT, seeded(i), { front: "rocket", trap: "oil", aim: 0.3, straightOnly: false, reserve: 0, tail: 0.5, recharge: 0, notice: 1 }));
      const drive = () => {
        drivers.forEach((d, seat) => {
          const c = createCommands();
          if (live.sim.countdown === 0) d.drive(live.sim.racers[seat], live.sim.racers, c, live.sim.field);
          live.press(seat, live.sim.tick + 1, [c]);
        });
        live.step();
      };
      const copy = buildRace(kit.track, start(kit.id)).sim;
      let busy = 0;
      for (let k = 0; k < 12; k++) {
        for (let i = 0; i < 400; i++) drive();
        const io = new StateReader(live.snapshots()[0]!);
        const { driven } = readHead(io, 4);
        copy.sync(io);
        expect(io.left).toBe(0);
        busy += live.sim.arsenal.traps.length + live.sim.arsenal.rockets.length;
        expect(copy.arsenal.traps.length).toBe(live.sim.arsenal.traps.length);
        expect(copy.order.map((r) => r.id)).toEqual(live.sim.order.map((r) => r.id));
        live.sim.racers.forEach((r, i) => {
          const c = copy.racers[i];
          expect(c.race.strips.toSorted()).toEqual(r.race.strips.toSorted());
          expect([c.race.lap, c.race.nextGate, c.fighter.energy, c.ghost, c.race.laps.length, c.race.splits.length]).toEqual([
            r.race.lap, r.race.nextGate, r.fighter.energy, r.ghost, r.race.laps.length, r.race.splits.length,
          ]);
          expect(c.distance).toBeCloseTo(r.distance, 2);
        });
        // Десятую секунды команды почти не меняются: копия обязана приехать туда же.
        for (let i = 0; i < 6; i++) copy.step(driven.map((d) => ({ ...d, fire: false, trap: false, reset: false })));
        for (let i = 0; i < 6; i++) drive();
        live.sim.racers.forEach((r, i) => expect(Math.hypot(copy.racers[i].car.x - r.car.x, copy.racers[i].car.y - r.car.y)).toBeLessThan(0.4));
      }
      expect(busy).toBeGreaterThan(0);
      live.dispose();
      copy.dispose();
    }
  });

  it("обрезанный и чужой снимок не читается", () => {
    const live = new LiveRace(TRACK_KITS[0], start());
    const shot = live.snapshots()[0]!;
    const copy = buildRace(TRACK_KITS[0].track, start()).sim;
    const read = (bytes: Uint8Array) => () => {
      const io = new StateReader(bytes);
      readHead(io, 4);
      copy.sync(io);
    };
    expect(read(shot.slice(0, shot.length - 3))).toThrow(RangeError);
    expect(read(Uint8Array.from([9, 9, 9]))).toThrow(RangeError);
    expect(read(shot)).not.toThrow();
  });
});

describe("нажатия по сети", () => {
  it("доходят без потерь, а мусор отбрасывается", () => {
    const c = { steer: -5 / 127, brake: true, reset: false, fire: true, trap: false, boost: false, dump: true };
    expect(unpackInputs(packInputs(700, [c, createCommands()]))).toMatchObject({ first: 700, commands: [c, createCommands()] });
    const odd = new StateWriter();
    odd.byte(1);
    odd.num(1.5);
    const huge = packInputs(1, Array.from({ length: MAX_BATCH + 1 }, createCommands));
    for (const bad of [[], [1], [2, 0, 0, 0, 0], [1, 0, 0, 0, 0, 128, 0], [1, 0, 0, 0, 0, 0, 200], [1, 0, 0, 0, 0, 1]]) expect(unpackInputs(Uint8Array.from(bad)), String(bad)).toBeNull();
    expect(unpackInputs(odd.done())).toBeNull();
    expect(unpackInputs(huge)).toBeNull();
  });

  it("лишние такты не ускоряют машину, опоздавший выстрел не пропадает", () => {
    const race = (press: (live: LiveRace, tick: number) => void) => {
      const live = new LiveRace(TRACK_KITS[0], start());
      for (let i = 0; i < 700; i++) {
        press(live, live.sim.tick + 1);
        live.step();
      }
      const { car, fighter } = live.sim.racers[0];
      live.dispose();
      return { y: car.y, x: car.x, energy: fighter.energy };
    };
    const go = createCommands();
    const honest = race((live, tick) => live.press(0, tick, [go]));
    // Шлёт каждый такт по десять раз и на минуту вперёд.
    const greedy = race((live, tick) => {
      for (let k = 0; k < 10; k++) live.press(0, tick, Array.from({ length: 100 }, () => go));
      live.press(0, tick + 3600, [go]);
    });
    expect(greedy).toEqual(honest);

    const fired = (late: number) => {
      const live = new LiveRace(TRACK_KITS[0], start());
      let shots = 0;
      for (let i = 0; i < 700; i++) {
        const tick = live.sim.tick + 1;
        live.press(0, tick - late, [{ ...go, fire: tick === 560 }]);
        shots += live.step()?.world.filter((e) => e.type === "launch" && e.by === "p1").length ?? 0;
      }
      live.dispose();
      return shots;
    };
    expect([fired(0), fired(5)]).toEqual([1, 1]);
  });
});

describe("гонка вдвоём при плохой связи", () => {
  /** Задержка туда и обратно, мс, и сколько метров допускаем в 95% случаев: ошибка соперника на экране и поправка своей машины. */
  it.each([
    [50, 0.2, 0.05],
    [100, 0.35, 0.05],
    [180, 0.65, 0.1],
  ])("задержка %i мс: своя машина не дёргается, соперники там, где их видит сервер", (rtt, rival, own) => {
    const { live, screens } = rideNet(TRACK_KITS[0], start(), { rtt, keys: true });
    for (const s of screens) {
      expect(percentile(s.rivals, 0.95)).toBeLessThan(rival);
      expect(percentile(s.own, 0.95)).toBeLessThan(own);
      // Попадания и толчки игра заранее не знает, поэтому редкие поправки больше.
      expect(percentile(s.own, 0.99)).toBeLessThan(1.2);
      expect(percentile(s.jerks.own, 0.99)).toBeLessThan(0.1);
      // Часы один раз встали на место в начале и больше не прыгали.
      expect(s.race.stats.jumps).toBe(1);
      expect(s.race.stats.ahead * SIM_DT * 1000).toBeLessThan(rtt * 1.2 + 80);
    }
    // Порядок и время финиша у обоих те же, что на сервере.
    for (const s of screens) {
      s.race.receive(live.snapshots()[s.seat]!);
      s.race.settle();
      expect(orderOf(s.race).slice(0, 2)).toEqual(orderOf(live).slice(0, 2));
      expect(s.race.finished).toBe(true);
    }
  }, 60_000);

  /** Живые люди вчетвером, дрожание и потерянные пакеты: у всех один порядок и одно время. */
  it.each([
    [2, 180, 0.01],
    [3, 100, 0.02],
    [4, 50, 0.03],
    [4, 180, 0.03],
  ])("%i людей, задержка %i мс, потери %d: финиш у всех одинаковый", (humans, rtt, loss) => {
    const conditions = raceOf(TRACK_KITS[1].id, { seed: 11, humans, drift: true });
    const { live, screens } = rideNet(TRACK_KITS[1], conditions, { rtt, jitter: rtt * 0.25, loss, keys: true });
    const truth = orderOf(live).slice(0, humans);
    for (const s of screens) {
      expect(percentile(s.own, 0.95)).toBeLessThan(0.3);
      expect(percentile(s.rivals, 0.95)).toBeLessThan(2);
      s.race.receive(live.snapshots()[s.seat]!);
      s.race.settle();
      expect(orderOf(s.race).slice(0, humans)).toEqual(truth);
    }
    live.dispose();
  }, 90_000);

  /** Мост над дорогой, прыжок через вади и виадук: этаж и полёт обязаны совпасть с сервером. */
  it.each(TRACK_KITS.filter((k) => k.track.relief).map((k) => [k.name, k] as const))("%s: высота у всех та же, что на сервере", (_, kit) => {
    const floors: number[] = [];
    const { live, screens } = rideNet(kit, raceOf(kit.id, { seed: 7, humans: 3 }), {
      rtt: 100,
      jitter: 25,
      loss: 0.02,
      keys: true,
      meanwhile(_t, all, { sim }) {
        // Экран впереди сервера на путь письма: за это время по высоте далеко не уехать, а мост выше на пять метров.
        for (const s of all) sim.racers.forEach((r, i) => i !== s.seat && floors.push(Math.abs(r.car.z - s.race.sim.racers[i].car.z)));
      },
    });
    const truth = orderOf(live).slice(0, 3);
    for (const s of screens) {
      expect(percentile(s.own, 0.95)).toBeLessThan(0.3);
      expect(percentile(s.rivals, 0.95)).toBeLessThan(1);
      s.race.receive(live.snapshots()[s.seat]!);
      s.race.settle();
      expect(orderOf(s.race).slice(0, 3)).toEqual(truth);
    }
    expect(percentile(floors, 0.95)).toBeLessThan(1);
    live.dispose();
  }, 90_000);

  it("соперники в прошлом отстают на метры: поэтому показываем их сейчас", () => {
    const error = (view: "now" | "past") =>
      percentile(rideNet(TRACK_KITS[0], start(), { rtt: 100, view, seconds: 30 }).screens.flatMap((s) => s.rivals), 0.5);
    expect(error("past")).toBeGreaterThan(10 * error("now"));
  }, 60_000);

  it("короткие провалы связи почти не видны", () => {
    const { screens } = rideNet(TRACK_KITS[1], start(TRACK_KITS[1].id), {
      rtt: 100,
      seconds: 60,
      meanwhile: (t, [a]) => (a.up.down = a.down.down = t % 6 < 0.4),
    });
    expect(percentile(screens[0].own, 0.99)).toBeLessThan(1);
    expect(screens[0].race.stats.jumps).toBeLessThanOrEqual(2);
    expect(percentile(screens[0].rivals, 0.95)).toBeLessThan(0.8);
  }, 60_000);

  it("связь пропала на четыре секунды: машину ведёт автопилот, потом игрок возвращается", () => {
    const seen = { auto: false, frozen: 0, speed: 0 };
    let back = 0;
    const { live, screens } = rideNet(TRACK_KITS[0], start(), {
      rtt: 100,
      seconds: 40,
      meanwhile(t, [a], { sim }) {
        const off = t > 20 && t < 24;
        a.up.down = a.down.down = off;
        if (off) {
          a.up.cut();
          a.down.cut();
          seen.frozen = Math.max(seen.frozen, a.race.sim.tick - sim.tick);
        }
        if (t > 23.9 && t < 24) seen.speed = Math.hypot(sim.racers[0].car.vx, sim.racers[0].car.vy);
        if (t > 24 && t < 24.4) seen.auto ||= a.race.substituted;
        if (t > 24 && !back && !a.race.substituted && a.race.stats.ahead > 0 && a.race.stats.ahead < 20) back = t;
      },
    });
    // Без снимков игра далеко вперёд не убегает, а машина на сервере едет, а не стоит у стены.
    expect(seen.frozen).toBeLessThan(50);
    expect(seen.speed).toBeGreaterThan(5);
    expect(seen.auto).toBe(true);
    expect(back).toBeGreaterThan(24);
    expect(back).toBeLessThan(25);
    const [a] = screens;
    const { car } = live.sim.racers[0];
    expect(Math.hypot(a.race.player.car.x - car.x, a.race.player.car.y - car.y)).toBeLessThan(8);
    expect(percentile(a.own.slice(-100), 0.95)).toBeLessThan(0.2);
  }, 60_000);
});
