// Все звуки игры считаются здесь формулами, готовых записей в проекте нет.
// Функции возвращают отсчёты от -1 до 1. Не зависят от браузера.
import { seeded } from "../ai/random";

/** Частота всех звуков. Для игры хватает, а памяти нужно вдвое меньше. */
export const SAMPLE_RATE = 22050;

const TAU = Math.PI * 2;

const render = (seconds: number, wave: (t: number, i: number) => number): Float32Array => {
  const out = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) out[i] = wave(i / SAMPLE_RATE, i);
  return out;
};

/** Привести самый громкий отсчёт к peak и убрать щелчок в конце. */
const finish = (sound: Float32Array, peak: number, loop = false): Float32Array => {
  let top = 1e-9;
  for (const v of sound) top = Math.max(top, Math.abs(v));
  const fade = Math.round(0.012 * SAMPLE_RATE);
  for (let i = 0; i < sound.length; i++) {
    const tail = loop ? 1 : Math.min(1, (sound.length - 1 - i) / fade);
    sound[i] *= (peak / top) * tail;
  }
  return sound;
};

/** Шум с плавающим срезом: сверху и снизу его ограничивают простые фильтры. */
const noise = (seed: number, low: (t: number) => number, high: (t: number) => number) => {
  const random = seeded(seed);
  let a = 0;
  let b = 0;
  let c = 0;
  return (t: number): number => {
    const kHigh = 1 - Math.exp((-TAU * high(t)) / SAMPLE_RATE);
    const kLow = 1 - Math.exp((-TAU * low(t)) / SAMPLE_RATE);
    a += kHigh * (random() * 2 - 1 - a);
    b += kHigh * (a - b);
    c += kLow * (b - c);
    return b - c;
  };
};

/** Тон, у которого частота меняется со временем. */
const tone = (freq: (t: number) => number) => {
  let phase = 0;
  return (t: number): number => {
    phase += freq(t) / SAMPLE_RATE;
    return Math.sin(TAU * phase);
  };
};

/** Склеить конец с началом, чтобы шум крутился по кругу без щелчка. */
const loopable = (sound: Float32Array, overlap: number): Float32Array => {
  const n = sound.length - overlap;
  const out = sound.slice(0, n);
  for (let i = 0; i < overlap; i++) {
    const k = i / overlap;
    out[i] = sound[i] * Math.sqrt(k) + sound[n + i] * Math.sqrt(1 - k);
  }
  return out;
};

/** Мотор на средних оборотах, секунда по кругу. Высоту меняет скорость воспроизведения. */
export function engine(): Float32Array {
  // Целые герцы: за секунду укладывается целое число волн, шва не слышно.
  const parts = [
    [30, 0.5],
    [60, 1],
    [90, 0.35],
    [120, 0.6],
    [180, 0.4],
    [240, 0.28],
    [360, 0.14],
    [480, 0.08],
  ];
  return finish(
    render(1, (t) => {
      let v = 0;
      for (const [f, a] of parts) v += a * Math.sin(TAU * f * t + f);
      // Цилиндры работают неровно, мягкое ограничение добавляет хрипа.
      return Math.tanh(1.6 * v * (1 + 0.22 * Math.sin(TAU * 15 * t)));
    }),
    0.8,
    true,
  );
}

/** Визг шин по кругу. */
export function skid(): Float32Array {
  const hiss = noise(3, () => 700, () => 2600);
  const overlap = Math.round(0.15 * SAMPLE_RATE);
  const raw = render(1 + 0.15, (t) => hiss(t) * (1 + 0.3 * Math.sin(TAU * 27 * t)));
  const squeal = render(1, (t) => 0.12 * Math.sin(TAU * 940 * t + 2.5 * Math.sin(TAU * 7 * t)));
  const out = loopable(raw, overlap);
  finish(out, 0.7, true);
  for (let i = 0; i < out.length; i++) out[i] += squeal[i] ?? 0;
  return finish(out, 0.8, true);
}

export function launch(): Float32Array {
  const jet = noise(5, () => 250, (t) => 3800 * Math.exp(-3.5 * t) + 500);
  const kick = tone((t) => 190 * Math.exp(-14 * t) + 55);
  return finish(
    render(0.65, (t) => jet(t) * 4 * Math.min(1, t * 60) * Math.exp(-4 * t) + kick(t) * Math.exp(-16 * t)),
    0.8,
  );
}

export function blast(): Float32Array {
  const roar = noise(7, () => 40, (t) => 2600 * Math.exp(-5 * t) + 180);
  const thump = tone((t) => 95 * Math.exp(-7 * t) + 34);
  return finish(
    render(0.95, (t) => Math.tanh(roar(t) * 5 * Math.exp(-4.5 * t) + thump(t) * 1.4 * Math.exp(-5 * t))),
    0.95,
  );
}

/** Удар по броне, которая выдержала. */
export function clank(): Float32Array {
  const parts = [412, 663, 1019, 1586, 2240];
  const crack = noise(9, () => 900, () => 5000);
  return finish(
    render(0.4, (t) => {
      let v = crack(t) * 2 * Math.exp(-60 * t);
      parts.forEach((f, i) => (v += (Math.sin(TAU * f * t) * Math.exp(-(9 + 5 * i) * t)) / (1 + i * 0.6)));
      return v;
    }),
    0.75,
  );
}

/** Пробой: треск и падающий тон, мотор словно захлебнулся. */
export function breach(): Float32Array {
  const crunch = noise(11, () => 300, (t) => 4200 * Math.exp(-4 * t) + 300);
  const fall = tone((t) => 420 * Math.exp(-3.2 * t) + 60);
  return finish(
    render(0.8, (t) => crunch(t) * 3 * Math.exp(-7 * t) + Math.tanh(3 * fall(t)) * 0.6 * Math.exp(-3 * t)),
    0.85,
  );
}

export function slip(): Float32Array {
  const wet = noise(13, () => 200, (t) => 900 + 600 * Math.sin(TAU * 9 * t));
  return finish(render(0.45, (t) => wet(t) * Math.min(1, t * 30) * Math.exp(-5 * t)), 0.6);
}

/** Ловушка упала на дорогу. */
export function drop(): Float32Array {
  const thud = tone((t) => 240 * Math.exp(-18 * t) + 70);
  const splash = noise(15, () => 400, () => 2000);
  return finish(render(0.25, (t) => thud(t) * Math.exp(-14 * t) + splash(t) * Math.exp(-22 * t)), 0.7);
}

/** Ноты подряд: частота и начало каждой. */
const notes = (list: readonly [number, number][], length: number, ring: number): Float32Array =>
  render(length, (t) => {
    let v = 0;
    for (const [f, at] of list) {
      if (t < at) continue;
      const u = t - at;
      const swell = Math.min(1, u * 200) * Math.exp(-ring * u);
      v += (Math.sin(TAU * f * u) + 0.3 * Math.sin(TAU * 2 * f * u)) * swell;
    }
    return v;
  });

export const charge = () => finish(notes([[660, 0], [990, 0.07]], 0.4, 12), 0.5);
export const repaired = () => finish(notes([[440, 0], [660, 0.08], [880, 0.16]], 0.55, 10), 0.45);
export const lap = () => finish(notes([[784, 0], [1046, 0.1]], 0.6, 8), 0.5);
export const warning = () => finish(notes([[1180, 0], [880, 0.06]], 0.14, 14), 0.55);
export const denied = () => finish(render(0.13, (t) => Math.sign(Math.sin(TAU * 130 * t)) * Math.exp(-12 * t)), 0.3);
export const count = () => finish(notes([[440, 0]], 0.22, 14), 0.5);
export const go = () => finish(notes([[880, 0], [1320, 0]], 0.6, 6), 0.6);
export const fanfare = () =>
  finish(notes([[523, 0], [659, 0.13], [784, 0.26], [1046, 0.4]], 1.4, 3.5), 0.7);

/** Дробовик: резкий хлопок, низкий толчок и лязг затвора. */
export function shot(): Float32Array {
  const crack = noise(61, () => 500, (t) => 700 + 7500 * Math.exp(-t * 38));
  const boom = tone((t) => 46 + 120 * Math.exp(-t * 26));
  const bolt = noise(67, () => 1800, () => 5200);
  return finish(
    render(0.42, (t) => {
      const rack = [0.2, 0.29].reduce((v, at) => v + (t > at ? Math.exp(-(t - at) * 90) : 0), 0);
      return 3.2 * crack(t) * Math.exp(-t * 17) + 0.9 * boom(t) * Math.exp(-t * 15) + 0.8 * bolt(t) * rack;
    }),
    0.95,
  );
}

/** Предмет лёг в слот. */
export const pickup = () => finish(notes([[587, 0], [880, 0.06], [1175, 0.12]], 0.4, 13), 0.5);

/** Нитро: свист раскрывается и тает, пока машина разгоняется. */
export function nitro(): Float32Array {
  const jet = noise(71, (t) => 300 + 900 * Math.min(1, t * 3), (t) => 1400 + 3600 * Math.min(1, t * 2.5));
  const hum = tone((t) => 70 + 60 * Math.min(1, t * 2));
  return finish(
    render(1.5, (t) => (3 * jet(t) + 0.35 * hum(t)) * Math.min(1, t * 14) * Math.exp(-1.3 * t)),
    0.7,
  );
}

/** «Шаленство»: рык мотора поверх пламени, выше и злее нитро. */
export function frenzy(): Float32Array {
  const fire = noise(79, (t) => 160 + 500 * Math.min(1, t * 4), (t) => 900 + 2600 * Math.min(1, t * 3));
  const roar = tone((t) => 58 + 74 * Math.min(1, t * 2.6));
  const bite = tone((t) => 117 + 150 * Math.min(1, t * 2.6));
  return finish(
    render(1.5, (t) => {
      const growl = roar(t) + 0.6 * Math.sign(bite(t)) * (0.7 + 0.3 * Math.sin(TAU * 23 * t));
      return (2.4 * fire(t) + 0.5 * growl) * Math.min(1, t * 18) * Math.exp(-1.1 * t);
    }),
    0.8,
  );
}

/** «Шаленство» вот-вот кончится: два коротких тона вниз. */
export const calming = () => finish(notes([[988, 0], [740, 0.12], [554, 0.24]], 0.2, 12), 0.55);

/** Щит раскрылся: низкий тон поднимается, поверх звон. */
export function shieldUp(): Float32Array {
  const rise = tone((t) => 180 + 420 * Math.min(1, t * 3.4));
  const ring = tone(() => 1240);
  return finish(render(0.6, (t) => rise(t) * Math.min(1, t * 30) * Math.exp(-5 * t) + 0.35 * ring(t) * Math.exp(-9 * t)), 0.55);
}

/** Щит погасил удар: глухой звон без лязга брони. */
export function shieldHit(): Float32Array {
  const bell = [311, 466, 740, 1108];
  const puff = noise(73, () => 200, () => 1800);
  return finish(
    render(0.55, (t) => bell.reduce((v, f, i) => v + (Math.sin(TAU * f * t) * Math.exp(-(6 + 3 * i) * t)) / (1 + i * 0.7), 0) + 1.5 * puff(t) * Math.exp(-28 * t)),
    0.7,
  );
}

/** Импульс: хлопок воздуха и гул, который расходится. */
export function impulse(): Float32Array {
  const wave = tone((t) => 320 * Math.exp(-9 * t) + 48);
  const air = noise(79, () => 120, (t) => 3000 * Math.exp(-7 * t) + 260);
  return finish(render(0.7, (t) => wave(t) * Math.exp(-5.5 * t) + 3 * air(t) * Math.exp(-8 * t)), 0.85);
}

/** ЭМИ: треск и тон, который срывается вниз. */
export function emp(): Float32Array {
  const fall = tone((t) => 1500 * Math.exp(-6 * t) + 90);
  const crackle = noise(83, () => 2200, () => 7000);
  return finish(
    render(0.65, (t) => fall(t) * Math.exp(-6 * t) + 2.4 * crackle(t) * (Math.sin(TAU * 37 * t) > 0.2 ? 1 : 0.1) * Math.exp(-7 * t)),
    0.6,
  );
}

/** Покупка в гараже: две звонкие ноты. */
export function coin(): Float32Array {
  const low = tone(() => 988);
  const high = tone(() => 1319);
  return finish(
    render(0.4, (t) => low(t) * Math.exp(-t * 26) + (t > 0.07 ? high(t) * Math.exp(-(t - 0.07) * 11) : 0)),
    0.55,
  );
}
