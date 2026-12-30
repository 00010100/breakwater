import * as THREE from "three";
import type { Region } from "./shapes";

// Все рисунки считаются формулами при запуске: чужих картинок в проекте нет.
// Работает без canvas, поэтому те же текстуры доступны в тестах.

export type RGB = readonly [number, number, number];

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const mixRgb = (a: RGB, b: RGB, t: number): RGB => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];
export const smoothstep = (from: number, to: number, x: number): number => {
  const t = clamp01((x - from) / (to - from));
  return t * t * (3 - 2 * t);
};
export const hexRgb = (hex: number): RGB => [
  ((hex >> 16) & 255) / 255,
  ((hex >> 8) & 255) / 255,
  (hex & 255) / 255,
];

const TABLE = 64;
const lattice = (() => {
  const out = new Float32Array(TABLE * TABLE);
  let s = 1234567;
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    out[i] = ((s >>> 8) & 0xffff) / 0xffff;
  }
  return out;
})();

/** Сглаженный шум 0–1. period — через сколько клеток узор повторяется, до 64. */
export function noise(x: number, y: number, period = TABLE, seed = 0): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const wrap = (v: number) => ((v % period) + period) % period;
  const x0 = wrap(xi);
  const x1 = wrap(xi + 1);
  const y0 = wrap(yi);
  const y1 = wrap(yi + 1);
  const at = (a: number, b: number) => lattice[((b + seed * 7) % TABLE) * TABLE + ((a + seed * 13) % TABLE)];
  return mix(mix(at(x0, y0), at(x1, y0), sx), mix(at(x0, y1), at(x1, y1), sx), sy);
}

/** Несколько слоёв шума, каждый вдвое мельче. */
export function fbm(x: number, y: number, octaves: number, period = TABLE, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const k = 2 ** i;
    sum += amp * noise(x * k, y * k, Math.min(TABLE, period * k), seed + i);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Картинка в памяти. Начало в левом нижнем углу, как у координат текстуры. */
export class Picture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;

  constructor(width: number, height = width) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4).fill(255);
  }

  /**
   * Закрасить прямоугольник. draw получает u и v от 0 до 1 внутри него.
   * Кайма повторяет край: иначе вдали соседние клетки атласа подмешиваются.
   */
  paint(x: number, y: number, w: number, h: number, draw: (u: number, v: number) => RGB | readonly [number, number, number, number], pad = 0): Region {
    const { data, width, height } = this;
    for (let j = -pad; j < h + pad; j++) {
      for (let i = -pad; i < w + pad; i++) {
        const px = x + i;
        const py = y + j;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const c = draw(clamp01((i + 0.5) / w), clamp01((j + 0.5) / h));
        const o = (py * width + px) * 4;
        data[o] = clamp01(c[0]) * 255;
        data[o + 1] = clamp01(c[1]) * 255;
        data[o + 2] = clamp01(c[2]) * 255;
        data[o + 3] = c.length === 4 ? clamp01(c[3]) * 255 : 255;
      }
    }
    return this.region(x, y, w, h);
  }

  region(x: number, y: number, w: number, h: number): Region {
    // Полпикселя внутрь: сглаживание не вылезает за клетку.
    return {
      u0: (x + 0.5) / this.width,
      v0: (y + 0.5) / this.height,
      u1: (x + w - 0.5) / this.width,
      v1: (y + h - 0.5) / this.height,
    };
  }

  texture({ repeat = false, linear = false, anisotropy = 4 } = {}): THREE.DataTexture {
    const t = new THREE.DataTexture(this.data, this.width, this.height, THREE.RGBAFormat);
    t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    if (!linear) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }
}

/** Расстояние от точки до отрезка. */
export function segment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// Цифры-трафарет из отрезков в клетке 1 × 2: своё начертание, без шрифтов.
const DIGIT_LINES: Record<string, readonly (readonly [number, number, number, number])[]> = {
  "0": [[0, 0, 1, 0], [1, 0, 1, 2], [1, 2, 0, 2], [0, 2, 0, 0]],
  "1": [[0.5, 0, 0.5, 2], [0.5, 2, 0.1, 1.6]],
  "2": [[0, 2, 1, 2], [1, 2, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0], [0, 0, 1, 0]],
  "3": [[0, 2, 1, 2], [1, 2, 1, 0], [1, 0, 0, 0], [0.2, 1, 1, 1]],
  "4": [[0, 2, 0, 1], [0, 1, 1, 1], [1, 2, 1, 0]],
  "5": [[1, 2, 0, 2], [0, 2, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0], [1, 0, 0, 0]],
  "6": [[1, 2, 0, 2], [0, 2, 0, 0], [0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1]],
  "7": [[0, 2, 1, 2], [1, 2, 0.4, 0]],
  "8": [[0, 0, 1, 0], [1, 0, 1, 2], [1, 2, 0, 2], [0, 2, 0, 0], [0, 1, 1, 1]],
};

/** Насколько точка закрашена надписью, 0–1. Начало надписи в (0, 0), высота 2. */
export function stencil(text: string, x: number, y: number, thick = 0.2, soft = 0.05): number {
  let best = 0;
  for (let i = 0; i < text.length; i++) {
    const lines = DIGIT_LINES[text[i]];
    if (!lines) continue;
    const lx = x - i * 1.6;
    if (lx < -0.5 || lx > 1.5) continue;
    for (const [ax, ay, bx, by] of lines) {
      best = Math.max(best, 1 - smoothstep(thick - soft, thick + soft, segment(lx, y, ax, ay, bx, by)));
    }
  }
  return best;
}

/** Косые полосы 0–1. */
export const stripes = (x: number, soft = 0.04): number => {
  const t = x - Math.floor(x);
  return smoothstep(0, soft, t) * (1 - smoothstep(0.5, 0.5 + soft, t));
};

const grey = (v: number): RGB => [v, v, v];

// ─── Атлас порта ────────────────────────────────────────────────────────────

export interface PortAtlas {
  texture: THREE.DataTexture;
  plain: Region;
  /** Борт контейнера: чистый и с номером. */
  side: readonly Region[];
  roof: Region;
  doors: Region;
  /** Гофрированная стена склада, ворота, окна. */
  wall: Region;
  shutter: Region;
  windows: Region;
  hazard: Region;
  crate: Region;
  concrete: Region;
  number: readonly Region[];
  /** Жёлтые таблички с чёрной цифрой от 1 до 8: номера кранов и блоков. */
  plate: readonly Region[];
}

/** Ржавчина и подтёки: 0 — чисто, 1 — ржавое пятно. */
const rust = (u: number, v: number, seed: number): number => {
  const spots = smoothstep(0.62, 0.8, fbm(u * 9, v * 4, 4, 64, seed));
  const drips = smoothstep(0.6, 0.85, noise(u * 40, v * 1.5, 64, seed + 3)) * smoothstep(0.2, 1, v) * 0.6;
  return clamp01(spots + drips * noise(u * 9, v * 3, 64, seed + 5));
};

const RUST: RGB = [0.42, 0.24, 0.15];

export function buildPortAtlas(size = 1024): PortAtlas {
  const k = size / 1024;
  const pic = new Picture(size, size * 0.625);
  const cell = (x: number, y: number, w: number, h: number, draw: (u: number, v: number) => RGB) =>
    pic.paint(x * k, y * k, w * k, h * k, draw, Math.round(6 * k));

  const corrugated = (u: number, ribs: number): number => {
    const t = (u * ribs) % 1;
    // Свет слева, тень справа от каждого ребра.
    return t < 0.12 ? 1.08 : t < 0.5 ? 1 : t < 0.64 ? 0.62 : 0.8;
  };
  const side = (seed: number, label: string) => (u: number, v: number): RGB => {
    const frame = u < 0.012 || u > 0.988 || v < 0.06 || v > 0.94;
    const seam = Math.min(u, 1 - u, v / 5, (1 - v) / 5);
    let c = frame ? 0.88 : corrugated(u, 38);
    c *= mix(0.86, 1.04, fbm(u * 14, v * 4, 3, 64, seed));
    c *= mix(0.72, 1, smoothstep(0, 0.22, v));
    if (!frame && seam < 0.016) c *= 0.7;
    if (label) {
      const s = stencil(label, (u - 0.68) * 26, (v - 0.4) * 5.2, 0.2, 0.08);
      c = mix(c, 1.5, s * 0.8);
    }
    return mixRgb(grey(c * 0.92), RUST, rust(u, v, seed) * 0.75);
  };
  const regions = {
    side: [cell(8, 8, 496, 108, side(1, "")), cell(520, 8, 496, 108, side(2, "07")), cell(8, 132, 496, 108, side(4, ""))],
    roof: cell(520, 132, 496, 104, (u, v) => {
      const frame = u < 0.012 || u > 0.988 || v < 0.05 || v > 0.95;
      let c = frame ? 0.92 : corrugated(u, 30) * 1.02;
      c *= mix(0.84, 1.06, fbm(u * 12, v * 3, 4, 64, 7));
      return mixRgb(grey(c * 0.95), RUST, rust(u, v, 9) * 0.5);
    }),
    doors: cell(8, 256, 112, 116, (u, v) => {
      const frame = u < 0.05 || u > 0.95 || v < 0.05 || v > 0.95 || Math.abs(u - 0.5) < 0.012;
      const bar = [0.2, 0.38, 0.62, 0.8].some((b) => Math.abs(u - b) < 0.018);
      const handle = Math.abs(v - 0.42) < 0.02 && Math.abs(Math.abs(u - 0.5) - 0.2) < 0.12;
      let c = frame ? 0.72 : bar || handle ? 1.1 : 0.86;
      c *= mix(0.84, 1.04, fbm(u * 5, v * 5, 3, 64, 12));
      return mixRgb(grey(c), RUST, rust(u, v, 14) * 0.7);
    }),
    wall: cell(136, 256, 376, 116, (u, v) => {
      let c = corrugated(u, 26) * 0.98;
      c *= mix(0.8, 1.05, fbm(u * 10, v * 4, 4, 64, 17));
      c *= mix(0.7, 1, smoothstep(0, 0.3, v));
      return mixRgb(grey(c), RUST, rust(u, v, 18) * 0.35);
    }),
    shutter: cell(528, 256, 116, 116, (u, v) => {
      const frame = u < 0.05 || u > 0.95 || v > 0.93;
      const t = (v * 16) % 1;
      return grey((frame ? 0.55 : t < 0.18 ? 0.5 : 0.82) * mix(0.85, 1.05, fbm(u * 5, v * 8, 3, 64, 21)));
    }),
    windows: cell(660, 256, 116, 116, (u, v) => {
      const cu = (u * 4) % 1;
      const cv = (v * 3) % 1;
      const glass = cu > 0.18 && cu < 0.82 && cv > 0.3 && cv < 0.78;
      return glass ? mixRgb([0.1, 0.17, 0.22], [0.35, 0.5, 0.58], clamp01((cu + cv) * 0.6 - 0.2)) : grey(0.93);
    }),
    hazard: cell(792, 256, 224, 52, (u, v) => {
      const s = stripes(u * 6 + v * 1.3, 0.05);
      const wear = smoothstep(0.55, 0.75, fbm(u * 16, v * 5, 4, 64, 25));
      const c = mixRgb([0.1, 0.1, 0.11], [0.97, 0.74, 0.12], s);
      return mixRgb(c, [0.55, 0.52, 0.48], wear * 0.55);
    }),
    concrete: cell(792, 324, 224, 48, (u, v) => {
      let c = mix(0.82, 1.04, fbm(u * 12, v * 4, 4, 64, 31));
      c *= mix(0.8, 1, smoothstep(0, 0.35, v));
      if (Math.min(u, 1 - u) < 0.012) c *= 0.6;
      return grey(c);
    }),
    crate: cell(8, 388, 116, 116, (u, v) => {
      const edge = Math.min(u, 1 - u, v, 1 - v);
      const plank = (v * 5) % 1;
      const brace = Math.abs(u - v) < 0.07;
      let c = edge < 0.1 || brace ? 1 : 0.8;
      if ((edge > 0.1 && plank < 0.08) || Math.abs(edge - 0.1) < 0.015) c = 0.45;
      return mixRgb([0, 0, 0], [0.86, 0.66, 0.42], c * mix(0.75, 1.1, fbm(u * 3, v * 22, 3, 64, 35)));
    }),
    plain: cell(136, 388, 240, 240, (u, v) => {
      const c = mix(0.84, 1.06, fbm(u * 6, v * 6, 5, 64, 41));
      const scratch = smoothstep(0.78, 0.9, noise(u * 60, v * 5, 64, 43)) * 0.1;
      return grey(c - scratch);
    }),
    number: ["03", "07", "12"].map((text, i) =>
      cell(392 + i * 124, 388, 112, 112, (u, v) => {
        const s = stencil(text, u * 4.4 - 0.9, v * 3.4 - 0.7, 0.24, 0.05);
        const worn = smoothstep(0.35, 0.6, fbm(u * 8, v * 8, 4, 64, 51 + i));
        const base = corrugated(u, 8) * 0.9;
        return grey(mix(base, 1.5, s * mix(0.5, 1, worn)));
      }),
    ),
    plate: [1, 2, 3, 4, 5, 6, 7, 8].map((n, i) =>
      cell(392 + i * 78, 516, 66, 108, (u, v) => {
        const edge = Math.min(u, 1 - u, (v * 108) / 66, ((1 - v) * 108) / 66);
        const s = Math.max(stencil(`${n}`, u * 2 - 0.5, v * 3.27 - 0.64, 0.22, 0.05), 1 - smoothstep(0.05, 0.08, edge));
        return mixRgb([0.98, 0.76, 0.14], [0.08, 0.08, 0.09], s);
      }),
    ),
  };
  return { texture: pic.texture(), ...regions };
}

// ─── Повторяющиеся покрытия ─────────────────────────────────────────────────

/** Бетонные плиты двора, клетка 12 × 12 м, плиты 3 × 4 м вразбежку. */
export function concreteTile(size = 512): THREE.DataTexture {
  const pic = new Picture(size);
  pic.paint(0, 0, size, size, (u, v) => {
    const row = Math.floor(v * 3);
    const across = u * 4 + (row % 3) * 0.5;
    const su = across % 1;
    const sv = (v * 3) % 1;
    const id = (Math.floor(across) % 4) + row * 5;
    let c = 0.95 + (((id * 37) % 7) / 7 - 0.5) * 0.07;
    c *= mix(0.93, 1.05, fbm(u * 9, v * 9, 5, 9, 61));
    // Затёртые пятна разной силы, без чётких краёв.
    c *= mix(1, 0.9, smoothstep(0.5, 0.75, fbm(u * 3, v * 3, 5, 3, 67)));
    const joint = Math.min(Math.min(su, 1 - su) * 3, Math.min(sv, 1 - sv) * 4);
    c *= mix(0.78, 1, smoothstep(0.02, 0.05, joint));
    const crack = Math.abs(fbm(u * 5, v * 5, 5, 5, 71) - 0.5);
    if (crack < 0.0035 && noise(u * 4, v * 4, 4, 73) > 0.6) c *= 0.8;
    return grey(c);
  });
  return pic.texture({ repeat: true });
}

/** Асфальт, клетка 10 × 10 м. */
export function asphaltTile(size = 512): THREE.DataTexture {
  const pic = new Picture(size);
  pic.paint(0, 0, size, size, (u, v) => {
    const grain = noise(u * 64, v * 64, 64, 81) * 0.5 + lattice[(Math.floor(u * size) * 31 + Math.floor(v * size) * 57) % lattice.length] * 0.5;
    let c = 0.86 + (grain - 0.5) * 0.16;
    c *= mix(0.88, 1.08, fbm(u * 5, v * 5, 4, 5, 83));
    const crack = Math.abs(fbm(u * 5, v * 5, 5, 5, 87) - 0.5);
    if (crack < 0.003 && noise(u * 3, v * 3, 3, 89) > 0.5) c *= 0.68;
    return grey(c);
  });
  return pic.texture({ repeat: true });
}

/** Утрамбованный грунт с мелкими камешками, клетка 9 × 9 м. */
export function dirtTile(size = 512): THREE.DataTexture {
  const pic = new Picture(size);
  pic.paint(0, 0, size, size, (u, v) => {
    const grain = lattice[(Math.floor(u * size) * 31 + Math.floor(v * size) * 57) % lattice.length];
    let c = 0.93 + (grain - 0.5) * 0.1;
    c *= mix(0.84, 1.08, fbm(u * 6, v * 6, 5, 6, 111));
    // Светлые камешки с тенью снизу.
    const stone = noise(u * 40, v * 40, 40, 113);
    if (stone > 0.83) c *= 1.12;
    else if (noise(u * 40, v * 40 - 0.35, 40, 113) > 0.83) c *= 0.82;
    return grey(c);
  });
  return pic.texture({ repeat: true });
}

/** Рябь: два разных узора в каналах r и g, мелкий в b. */
export function waterNoise(size = 256): THREE.DataTexture {
  const pic = new Picture(size);
  const ridge = (x: number) => 1 - Math.abs(x * 2 - 1);
  pic.paint(0, 0, size, size, (u, v) => [
    ridge(fbm(u * 8, v * 8, 4, 8, 91)),
    ridge(fbm(u * 6, v * 6, 4, 6, 95)),
    fbm(u * 3, v * 3, 3, 3, 97),
  ]);
  return pic.texture({ repeat: true, linear: true, anisotropy: 1 });
}

/** Следы шин поперёк колеи: прозрачность, вдоль дороги повторяется. */
export function rubberTile(): THREE.DataTexture {
  const pic = new Picture(64, 256);
  pic.paint(0, 0, 64, 256, (u, v) => {
    const edge = smoothstep(0, 0.25, u) * (1 - smoothstep(0.75, 1, u));
    const along = mix(0.35, 1, fbm(u * 6, v * 8, 3, 8, 101));
    return [0.09, 0.085, 0.09, edge * along];
  });
  return pic.texture({ repeat: true });
}

/** Стёртая краска разметки: только прозрачность. */
export function wornPaint(size = 256): THREE.DataTexture {
  const pic = new Picture(size);
  pic.paint(0, 0, size, size, (u, v) => [1, 1, 1, mix(0.45, 1, smoothstep(0.3, 0.52, fbm(u * 10, v * 10, 5, 10, 107)))]);
  return pic.texture({ repeat: true });
}

/** Мягкий клуб дыма, искра, вспышка и кольцо: четыре клетки 2 × 2. */
export function particleAtlas(size = 256): THREE.DataTexture {
  const pic = new Picture(size);
  const h = size / 2;
  pic.paint(0, 0, h, h, (u, v) => {
    const x = u * 2 - 1;
    const y = v * 2 - 1;
    const r = Math.hypot(x, y) + (fbm(u * 5, v * 5, 4, 64, 111) - 0.5) * 0.55;
    const a = 1 - smoothstep(0.25, 0.86, r);
    const lit = mix(0.72, 1, clamp01(0.5 + y * 0.45 + (fbm(u * 7, v * 7, 3, 64, 117) - 0.5)));
    return [lit, lit, lit, Math.hypot(x, y) > 0.98 ? 0 : a];
  });
  pic.paint(h, 0, h, h, (u, v) => {
    const r = Math.hypot(u * 2 - 1, v * 2 - 1);
    return [1, 1, 1, Math.max(0, 1 - r) ** 2.2];
  });
  pic.paint(0, h, h, h, (u, v) => {
    const x = u * 2 - 1;
    const y = v * 2 - 1;
    const r = Math.hypot(x, y);
    const rays = 0.55 + 0.45 * Math.cos(Math.atan2(y, x) * 9 + noise(u * 8, v * 8) * 5);
    return [1, 1, 1, clamp01((1 - r / (0.45 + 0.5 * rays)) * 2.4)];
  });
  pic.paint(h, h, h, h, (u, v) => {
    const r = Math.hypot(u * 2 - 1, v * 2 - 1);
    return [1, 1, 1, smoothstep(0.6, 0.86, r) * (1 - smoothstep(0.88, 0.97, r))];
  });
  return pic.texture({ anisotropy: 1 });
}

/** Лужа масла, вписанная в клетку: радужные разводы, лопасти и капли вокруг. */
export function oilTexture(): THREE.DataTexture {
  const w = 160;
  const h = 256;
  const pic = new Picture(w, h);
  const drops: readonly RGB[] = [
    [-0.88, 0.8, 0.09],
    [0.9, -0.62, 0.07],
    [0.82, 0.9, 0.06],
    [-0.92, -0.86, 0.08],
    [0.94, 0.3, 0.05],
  ];
  pic.paint(0, 0, w, h, (u, v) => {
    const x = u * 2 - 1;
    const y = v * 2 - 1;
    const a = Math.atan2(y, x);
    // Скруглённый прямоугольник: лужа занимает почти всю зону, где скользко.
    const r = (Math.abs(x) ** 3.2 + Math.abs(y) ** 3.2) ** (1 / 3.2);
    const edge = 0.83 + 0.07 * Math.sin(a * 5 + 1) + 0.05 * Math.sin(a * 9 + 2) + 0.03 * Math.sin(a * 14);
    let depth = edge - r;
    for (const [dx, dy, dr] of drops) depth = Math.max(depth, dr - Math.hypot(x - dx, (y - dy) * 1.6));
    const alpha = smoothstep(-0.012, 0.012, depth);
    const swirl = fbm(u * 3 + noise(u * 4, v * 6, 64, 121) * 1.6, v * 5 + noise(u * 5, v * 4, 64, 123) * 1.6, 4, 64, 125);
    const phase = swirl * 15 + r * 3;
    const rainbow: RGB = [
      0.36 + 0.26 * Math.sin(phase),
      0.3 + 0.2 * Math.sin(phase + 2.1),
      0.42 + 0.26 * Math.sin(phase + 4.2),
    ];
    const film = smoothstep(0.44, 0.7, swirl + 0.12 * (1 - r)) * smoothstep(0.03, 0.2, depth);
    const c = mixRgb([0.075, 0.07, 0.085], rainbow, film * 0.8);
    // Светлый ободок: толщина лужи.
    const rim = smoothstep(0, 0.02, depth) * (1 - smoothstep(0.03, 0.06, depth)) * 0.16;
    return [c[0] + rim, c[1] + rim, c[2] + rim, alpha * 0.96];
  });
  return pic.texture({ anisotropy: 2 });
}
