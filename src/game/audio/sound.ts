import { type ItemId, ITEMS } from "../content/items";
import type { RaceLike } from "../match";
import { threatsTo } from "../sim/threats";
import { localVelocity } from "../sim/car";
import type { CarState, SimEvent, WorldEvent } from "../sim/types";
import * as synth from "./synth";

const SOUNDS = {
  engine: synth.engine,
  skid: synth.skid,
  launch: synth.launch,
  shot: synth.shot,
  coin: synth.coin,
  blast: synth.blast,
  clank: synth.clank,
  breach: synth.breach,
  slip: synth.slip,
  drop: synth.drop,
  charge: synth.charge,
  repaired: synth.repaired,
  lap: synth.lap,
  warning: synth.warning,
  denied: synth.denied,
  pickup: synth.pickup,
  nitro: synth.nitro,
  frenzy: synth.frenzy,
  calming: synth.calming,
  shieldUp: synth.shieldUp,
  shieldHit: synth.shieldHit,
  impulse: synth.impulse,
  emp: synth.emp,
  count: synth.count,
  go: synth.go,
  fanfare: synth.fanfare,
};
export type SoundName = keyof typeof SOUNDS;

/** Чем звучит применённый предмет. */
const USED: Record<ItemId, SoundName> = { nitro: "nitro", shield: "shieldUp", impulse: "impulse", repair: "repaired", interceptor: "launch", emp: "emp", frenzy: "frenzy" };

const MASTER = 0.6;
/** На таком расстоянии чужой взрыв вдвое тише, метры. */
const HALF_DISTANCE = 16;
/** Дальше этого событие не слышно. */
const HEARING = 70;
/** Границы передач, м/с: по ним меняются обороты мотора. */
const GEARS = [0, 8, 15, 23, 34];
/** Пауза между сигналами, пока в машину целятся, секунды. */
const AIMED_EVERY = 0.8;
/** О ракете предупреждаем звуком за столько секунд до попадания. */
const SOON = 1.2;

/** Скорость воспроизведения мотора: обороты растут внутри передачи и падают на следующей. */
export function engineRate(speed: number): number {
  const v = Math.max(0, speed);
  let gear = 1;
  while (gear < GEARS.length - 1 && v > GEARS[gear]) gear += 1;
  const from = GEARS[gear - 1];
  const rev = Math.min(1, (v - from) / (GEARS[gear] - from));
  return 0.75 + 0.12 * gear + rev * 0.75;
}

export const loudness = (metres: number): number =>
  metres > HEARING ? 0 : 1 / (1 + (metres / HALF_DISTANCE) ** 2);

/**
 * Звук заезда. Браузер разрешает его только после касания или клавиши,
 * поэтому до unlock() ничего не создаётся и все вызовы молчат.
 */
export class GameAudio {
  private muted: boolean;
  private readonly create: () => AudioContext;
  private context: AudioContext | null = null;
  private master!: GainNode;
  private readonly buffers = new Map<SoundName, AudioBuffer>();
  private readonly samples = new Map<SoundName, Float32Array>();
  private engine!: { source: AudioBufferSourceNode; gain: GainNode };
  private skid!: { source: AudioBufferSourceNode; gain: GainNode };
  private lastCount = 0;
  private sinceWarning = Infinity;
  /** О какой ракете уже предупредили. */
  private warned: number | null = null;
  /** Сколько «Шаленства» оставалось на прошлом кадре. */
  private frenzy = 0;

  constructor(muted: boolean, create: () => AudioContext = () => new AudioContext()) {
    this.muted = muted;
    this.create = create;
    // Считаем заранее, чтобы первое касание не вызвало заминку.
    for (const name of Object.keys(SOUNDS) as SoundName[]) this.samples.set(name, SOUNDS[name]());
  }

  /** Вызвать из обработчика касания или клавиши. Повторные вызовы безвредны. */
  unlock(): void {
    if (this.muted) return;
    try {
      if (!this.context) this.build();
      if (this.context!.state !== "running") void this.context!.resume();
    } catch {
      // Звука в этом браузере нет: играем молча.
      this.muted = true;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.pause();
    else this.unlock();
  }

  /** Вкладка скрыта. */
  pause(): void {
    if (this.context?.state === "running") void this.context.suspend();
  }

  /** Меню и пауза: мотор и шины замолкают, остальные звуки играют. */
  idle(): void {
    if (!this.context) return;
    const now = this.context.currentTime;
    for (const { gain } of [this.engine, this.skid]) gain.gain.setTargetAtTime(0, now, 0.05);
  }

  private build(): void {
    const ctx = this.create();
    this.context = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = MASTER;
    // Несколько взрывов сразу не должны хрипеть.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.ratio.value = 12;
    this.master.connect(limiter);
    limiter.connect(ctx.destination);
    for (const [name, data] of this.samples) {
      const buffer = ctx.createBuffer(1, data.length, synth.SAMPLE_RATE);
      buffer.getChannelData(0).set(data);
      this.buffers.set(name, buffer);
    }
    this.engine = this.loop("engine");
    this.skid = this.loop("skid");
  }

  private loop(name: SoundName) {
    const ctx = this.context!;
    const source = ctx.createBufferSource();
    source.buffer = this.buffers.get(name)!;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    gain.connect(this.master);
    source.start();
    return { source, gain };
  }

  play(name: SoundName, volume = 1, rate = 1): void {
    if (!this.context || this.muted || volume < 0.02) return;
    const source = this.context.createBufferSource();
    source.buffer = this.buffers.get(name)!;
    source.playbackRate.value = rate;
    const gain = this.context.createGain();
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(this.master);
    source.start();
  }

  /** События такта: своя машина и всё, что слышно вокруг. */
  onEvents(own: readonly SimEvent[], world: readonly WorldEvent[], me: CarState): void {
    for (const e of world) {
      const volume = loudness(Math.hypot(e.x - me.x, e.y - me.y));
      if (e.type === "launch") this.play("launch", 0.8 * volume);
      if (e.type === "shot") this.play("shot", 0.9 * volume);
      if (e.type === "crate") this.play("clank", 0.45 * volume, 1.5);
      if (e.type === "drop") this.play("drop", 0.8 * volume);
      // Разряд ЭМИ слышно на всей трассе: он всех и достаёт.
      if (e.type === "use") this.play(USED[e.item], 0.7 * volume);
      if (e.type === "discharge") this.play("emp", 0.75, 0.8);
      if (e.type === "swat") this.play("blast", 0.7 * volume, 1.6);
      if (e.type === "intercept") this.play("blast", volume, 1.4);
      if (e.type === "blast") this.play("blast", volume, e.cause === "mine" ? 0.85 : 1.15);
    }
    for (const e of own) {
      if (e.type === "hurt" && e.result === "hit") this.play(e.cause === "oil" ? "slip" : "clank");
      if (e.type === "hurt" && e.result === "breach") this.play("breach");
      if (e.type === "hurt" && e.result === "blocked") this.play("shieldHit");
      if (e.type === "pickup") this.play("pickup");
      if (e.type === "dumped") this.play("drop", 0.5, 1.5);
      if (e.type === "swapped") this.play("pickup", 0.6, 0.8);
      if (e.type === "intercept") this.play("shieldHit");
      if (e.type === "touch" || e.type === "bump") this.play("clank", 0.3, 0.55);
      // Приземление: глухой удар тем громче, чем быстрее машина падала.
      if (e.type === "land" && e.fall > 1) this.play("clank", Math.min(0.55, e.fall * 0.08), 0.42);
      if (e.type === "charge") this.play("charge", 0.5);
      if (e.type === "strip") this.play("charge", 1, 1.12);
      if (e.type === "repaired") this.play("repaired");
      if (e.type === "denied") this.play("denied");
      if (e.type === "lap") this.play("lap");
      if (e.type === "finish") this.play("fanfare");
    }
  }

  /** Каждый кадр: мотор, шины, отсчёт и предупреждение об атаке. */
  frame({ sim, player }: RaceLike, frameSeconds: number): void {
    if (!this.context || this.muted) return;
    const now = this.context.currentTime;
    const { forward, lateral } = localVelocity(player.car);
    const glide = (param: AudioParam, value: number) => param.setTargetAtTime(value, now, 0.05);
    glide(this.engine.source.playbackRate, engineRate(forward));
    glide(this.engine.gain.gain, player.fighter.breach > 0 ? 0.07 : 0.16);
    const sliding = Math.min(1, Math.max(0, Math.abs(lateral) - 1.2) / 4);
    glide(this.skid.gain.gain, 0.3 * sliding);

    // Сигнал за полсекунды до конца «Шаленства».
    const { frenzy } = player.fighter;
    if (this.frenzy > ITEMS.frenzy.warn && frenzy <= ITEMS.frenzy.warn && frenzy > 0) this.play("calming");
    this.frenzy = frenzy;

    const count = Math.ceil(sim.countdown - 1e-6);
    if (count !== this.lastCount) {
      if (count > 0) this.play("count");
      else if (sim.countdown === 0 && this.lastCount > 0) this.play("go");
      this.lastCount = count;
    }

    this.sinceWarning += frameSeconds;
    const [threat] = threatsTo(sim, player);
    if (!threat) return;
    if (threat.flying) {
      // Про каждую ракету один негромкий сигнал. Дальше частоту ведёт мишень.
      if (threat.eta! > SOON || threat.id === this.warned) return;
      this.warned = threat.id;
      this.play("warning", 0.5);
    } else if (this.sinceWarning >= AIMED_EVERY) this.play("warning", 0.3);
    else return;
    this.sinceWarning = 0;
  }
}
