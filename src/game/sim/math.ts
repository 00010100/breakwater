// Синус, косинус, тангенс, угол и длина для симуляции.
//
// Стандарт не требует, чтобы Math.sin, Math.cos, Math.tan и Math.atan2 давали
// во всех браузерах одинаковые последние биты, и на деле они разные: у Chrome,
// Safari и Node свои таблицы. За полторы минуты заезда такая разница может
// вырасти, а сервер повторяет заезд игрока и должен получить то же самое.
// Здесь только + − × ÷ и корень, их результат стандарт задаёт точно.
//
// Формулы и числа взяты из fdlibm (Copyright (C) 1993 by Sun Microsystems, Inc.
// All rights reserved. Permission to use, copy, modify, and distribute this
// software is freely granted, provided that this notice is preserved).

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
/** Где в записи числа старшие 32 бита: зависит от порядка байтов процессора. */
const HIGH = (() => {
  f64[0] = 1;
  return u32[1] !== 0 ? 1 : 0;
})();

/** Четверть числа без младших битов. */
function roughQuarter(x: number): number {
  f64[0] = x;
  u32[HIGH] -= 0x00200000;
  u32[1 - HIGH] = 0;
  return f64[0];
}

/** Показатель степени двойки в записи числа. */
function exponent(x: number): number {
  f64[0] = x;
  return (u32[HIGH] >>> 20) & 0x7ff;
}

/** Меньше этого синус и сам угол неразличимы: 2⁻²⁷. */
const TINY = 7.450580596923828125e-9;
/** Границы сравниваются по старшим битам, как в fdlibm. */
const QUARTER_PI = 0.7853984832763672;
const THREE_QUARTER_PI = 2.3561935424804688;

// ─── Синус и косинус ────────────────────────────────────────────────────

/** Синус x + y, где |x| не больше π/4, а y — потерянный хвост. */
function sinNear(x: number, y: number, tail: boolean): number {
  if (Math.abs(x) < TINY) return x;
  const z = x * x;
  const v = z * x;
  const r =
    8.33333333332248946124e-3 +
    z *
      (-1.98412698298579493134e-4 +
        z * (2.75573137070700676789e-6 + z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10)));
  const s1 = -1.66666666666666324348e-1;
  return tail ? x - (z * (0.5 * y - v * r) - y - v * s1) : x + v * (s1 + z * r);
}

/** Косинус x + y в тех же пределах. */
function cosNear(x: number, y: number): number {
  const ax = Math.abs(x);
  if (ax < TINY) return 1;
  const z = x * x;
  const r =
    z *
    (4.16666666666666019037e-2 +
      z *
        (-1.38888888888741095749e-3 +
          z *
            (2.48015872894767294178e-5 +
              z * (-2.75573143513906633035e-7 + z * (2.08757232129817482790e-9 + z * -1.13596475577881948265e-11)))));
  if (ax < 0.2999997138977051) return 1 - (0.5 * z - (z * r - x * y));
  const q = ax >= 0.7812509536743164 ? 0.28125 : roughQuarter(ax);
  return 1 - q - (0.5 * z - q - (z * r - x * y));
}

const HALF_PI = [1.57079632673412561417, 6.07710050630396597660e-11, 2.02226624871116645580e-21] as const;
const HALF_PI_TAIL = [6.07710050650619224932e-11, 2.02226624879595063154e-21, 8.47842766036889956997e-32] as const;

/** Остаток после деления на π/2: сначала число, потом его хвост. */
const rest = { x: 0, y: 0 };

/** Привести угол к |x| ≤ π/4. Возвращает, сколько четвертей оборота отнято. */
function reduce(angle: number): number {
  const a = Math.abs(angle);
  const n = a < THREE_QUARTER_PI ? 1 : Math.floor(a * 6.36619772367581382433e-1 + 0.5);
  let r = a - n * HALF_PI[0];
  let w = n * HALF_PI_TAIL[0];
  let x = r - w;
  // Угол почти кратен π/2: вычитание съело точность, нужны следующие биты π.
  const from = exponent(a);
  for (const [i, limit] of [
    [1, 16],
    [2, 49],
  ]) {
    if (from - exponent(x) <= limit) break;
    const t = r;
    w = n * HALF_PI[i];
    r = t - w;
    w = n * HALF_PI_TAIL[i] - (t - r - w);
    x = r - w;
  }
  const y = r - x - w;
  rest.x = angle < 0 ? -x : x;
  rest.y = angle < 0 ? -y : y;
  return angle < 0 ? -n : n;
}

export function sin(x: number): number {
  if (Math.abs(x) < QUARTER_PI) return sinNear(x, 0, false);
  const n = reduce(x) & 3;
  const v = n & 1 ? cosNear(rest.x, rest.y) : sinNear(rest.x, rest.y, true);
  return n & 2 ? -v : v;
}

export function cos(x: number): number {
  if (Math.abs(x) < QUARTER_PI) return cosNear(x, 0);
  const n = reduce(x) & 3;
  const v = n & 1 ? sinNear(rest.x, rest.y, true) : cosNear(rest.x, rest.y);
  return n === 1 || n === 2 ? -v : v;
}

export const tan = (x: number): number => sin(x) / cos(x);

// ─── Угол ───────────────────────────────────────────────────────────────

/** Арктангенс 0,5, 1, 1,5 и бесконечности и хвосты этих чисел. */
const ATAN = [4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1, 1.570796326794896558] as const;
const ATAN_TAIL = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17] as const;

/** Арктангенс x ≥ 0. */
function atan(x: number): number {
  if (x < TINY) return x;
  const part = x < 0.4375 ? -1 : x < 0.6875 ? 0 : x < 1.1875 ? 1 : x < 2.4375 ? 2 : 3;
  let t = x;
  if (part === 0) t = (2 * x - 1) / (2 + x);
  if (part === 1) t = (x - 1) / (x + 1);
  if (part === 2) t = (x - 1.5) / (1 + 1.5 * x);
  if (part === 3) t = -1 / x;
  const z = t * t;
  const w = z * z;
  const odd =
    z *
    (3.33333333333329318027e-1 +
      w *
        (1.42857142725034663711e-1 +
          w *
            (9.09088713343650656196e-2 +
              w * (6.66107313738753120669e-2 + w * (4.97687799461593236017e-2 + w * 1.62858201153657823623e-2)))));
  const even =
    w *
    (-1.99999999998764832476e-1 +
      w *
        (-1.1111110405462355788e-1 +
          w * (-7.69187620504482999495e-2 + w * (-5.83357013379057348645e-2 + w * -3.6531572744216915527e-2))));
  if (part === -1) return t - t * (odd + even);
  return ATAN[part] - (t * (odd + even) - ATAN_TAIL[part] - t);
}

const PI_TAIL = 1.2246467991473531772e-16;

export function atan2(y: number, x: number): number {
  const down = y < 0 || Object.is(y, -0);
  const back = x < 0 || Object.is(x, -0);
  if (y === 0) return back ? (down ? -Math.PI : Math.PI) : y;
  if (x === 0) return down ? -Math.PI / 2 : Math.PI / 2;
  const z = atan(Math.abs(y / x));
  if (!back) return down ? -z : z;
  return down ? z - PI_TAIL - Math.PI : Math.PI - (z - PI_TAIL);
}

// ─── Длина ──────────────────────────────────────────────────────────────

/** Длина вектора. Большая сторона вынесена за корень. */
export function hypot(x: number, y: number): number {
  const a = Math.abs(x);
  const b = Math.abs(y);
  const max = a > b ? a : b;
  if (max === 0) return 0;
  const p = a / max;
  const q = b / max;
  return Math.sqrt(p * p + q * q) * max;
}

// ─── Затухание ──────────────────────────────────────────────────────────

/** e⁻ˣ для малого x ≥ 0: за такт столько трения и бывает. До x = 0,05 точнее 10⁻⁶. */
export const fade = (x: number): number => 1 / (1 + x * (1 + x * (0.5 + x / 6)));
