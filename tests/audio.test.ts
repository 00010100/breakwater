import { beforeAll, describe, expect, it } from "vitest";
import { engineRate, GameAudio, loudness } from "../src/game/audio/sound";
import * as synth from "../src/game/audio/synth";
import { Match } from "../src/game/match";
import { loadPhysics } from "../src/game/sim/sim";
import { createCommands } from "../src/game/sim/types";
import { track } from "./helpers";

beforeAll(loadPhysics);

const { SAMPLE_RATE, ...sounds } = synth;
const all = Object.entries(sounds).map(([name, make]) => [name, make()] as const);

describe("звуки", () => {
  it.each(all)("%s: слышно, без перегруза и мусора", (_, data) => {
    expect(data.every(Number.isFinite)).toBe(true);
    const peak = data.reduce((top, v) => Math.max(top, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.25);
    expect(peak).toBeLessThanOrEqual(1);
    expect(data.length / SAMPLE_RATE).toBeLessThanOrEqual(1.5);
  });

  it("мотор и шины крутятся по кругу без щелчка, остальные кончаются тишиной", () => {
    for (const [name, data] of all) {
      const last = data[data.length - 1];
      if (name !== "engine" && name !== "skid") {
        expect(Math.abs(last)).toBeLessThan(0.01);
        continue;
      }
      // Скачок на стыке не больше обычного шага между соседними отсчётами.
      let step = 0;
      for (let i = 1; i < data.length; i++) step = Math.max(step, Math.abs(data[i] - data[i - 1]));
      expect(Math.abs(data[0] - last)).toBeLessThanOrEqual(step);
    }
  });

  it("обороты растут внутри передачи и падают при переключении", () => {
    expect(engineRate(7)).toBeGreaterThan(engineRate(2));
    expect(engineRate(8.5)).toBeLessThan(engineRate(7.9));
    expect(engineRate(31)).toBeGreaterThan(engineRate(24));
    for (let v = -3; v < 40; v += 0.5) {
      expect(engineRate(v)).toBeGreaterThan(0.7);
      expect(engineRate(v)).toBeLessThan(2.1);
    }
  });

  it("дальние взрывы тише, совсем далёкие не слышны", () => {
    expect(loudness(0)).toBe(1);
    expect(loudness(16)).toBeCloseTo(0.5, 5);
    expect(loudness(100)).toBe(0);
  });
});

/** Подмена Web Audio: запоминает, что запускали. */
function fakeContext() {
  const started: { length: number; loop: boolean; volume: number }[] = [];
  const param = (value: number) => ({
    value,
    setTargetAtTime(v: number) {
      this.value = v;
    },
  });
  const node = (extra: object) => ({ connect: (to: unknown) => to, ...extra });
  const context = {
    state: "suspended",
    currentTime: 0,
    destination: {},
    resume: async () => void (context.state = "running"),
    suspend: async () => void (context.state = "suspended"),
    createGain: () => node({ gain: param(1) }),
    createDynamicsCompressor: () => node({ threshold: param(0), ratio: param(1) }),
    createBuffer: (_: number, length: number) => {
      const data = new Float32Array(length);
      return { length, getChannelData: () => data };
    },
    createBufferSource: () => {
      const source = {
        buffer: null as { length: number } | null,
        loop: false,
        playbackRate: param(1),
        out: null as { gain: { value: number } } | null,
        connect(to: { gain: { value: number } }) {
          source.out = to;
        },
        start: () =>
          void started.push({
            length: source.buffer!.length,
            loop: source.loop,
            volume: source.out!.gain.value,
          }),
      };
      return source;
    },
  };
  return { context, started, create: () => context as unknown as AudioContext };
}

const lengthOf = (name: keyof typeof sounds) => sounds[name]().length;

describe("звук заезда", () => {
  const me = { x: 0, y: 0, z: 0, vz: 0, air: 0, heading: 0, vx: 0, vy: 0, yawRate: 0, steer: 0, throttle: 1, touchingWall: false, scrape: 0 };
  const blast = { type: "blast", x: me.x + 5, y: me.y, by: "x", cause: "rocket", hit: true } as const;

  it("молчит до касания, после него играет мотор и события", () => {
    const { started, create } = fakeContext();
    const audio = new GameAudio(false, create);
    audio.onEvents([], [blast], me);
    expect(started).toEqual([]);
    audio.unlock();
    expect(started.map((s) => s.loop)).toEqual([true, true]);
    audio.onEvents([{ type: "hurt", by: "krab", cause: "rocket", result: "breach", damage: 10, slowed: 0 }], [blast], me);
    expect(started.slice(2).map((s) => s.length)).toEqual([lengthOf("blast"), lengthOf("breach")]);
  });

  it("выключенный звук ничего не создаёт, включается по кнопке", () => {
    const { context, started, create } = fakeContext();
    const audio = new GameAudio(true, create);
    audio.unlock();
    audio.onEvents([], [blast], me);
    expect(started).toEqual([]);
    audio.setMuted(false);
    expect(context.state).toBe("running");
    audio.onEvents([], [blast], me);
    expect(started).toHaveLength(3);
    audio.setMuted(true);
    expect(context.state).toBe("suspended");
    audio.onEvents([], [blast], me);
    expect(started).toHaveLength(3);
  });

  it("браузер без Web Audio не ломает игру", () => {
    const audio = new GameAudio(false, () => {
      throw new Error("нет звука");
    });
    audio.unlock();
    audio.onEvents([], [blast], me);
    audio.frame(new Match(track, 1), 1 / 60);
  });

  it("отсчёт: три сигнала и старт", () => {
    const { started, create } = fakeContext();
    const audio = new GameAudio(false, create);
    audio.unlock();
    const match = new Match(track, 1);
    for (let i = 0; i < 200; i++) {
      audio.frame(match, 1 / 60);
      match.step(createCommands());
    }
    const played = started.slice(2).map((s) => s.length);
    expect(played.filter((n) => n === lengthOf("count"))).toHaveLength(3);
    expect(played.filter((n) => n === lengthOf("go"))).toHaveLength(1);
  });
});
