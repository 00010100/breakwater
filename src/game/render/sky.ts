import * as THREE from "three";
import type { TrackDef } from "../content/types";
import { CHASE_FAR } from "./camera";
import { hexRgb, mixRgb, smoothstep } from "./textures";

/** Свет места: дымка у горизонта, небо над ней, солнце и рассеянный свет сверху и снизу. */
interface Mood {
  haze: number;
  top: number;
  sun: number;
  power: number;
  sky: number;
  ground: number;
  fill: number;
  /** Ночь: у машин горят фары. */
  night?: boolean;
}
const DAY = { sun: 0xffe9c4, power: 3.1, sky: 0xcfe6ff, ground: 0x9a8468, fill: 1.55 };
export const MOODS: Record<TrackDef["theme"], Mood> = {
  port: { haze: 0xd4e2e6, top: 0x5ba3d6, ...DAY },
  quarry: { haze: 0xecdcbc, top: 0x79b0d4, ...DAY },
  neon: { haze: 0x1b2c4d, top: 0x080e1d, sun: 0xa9c4ff, power: 1.15, sky: 0x86a5e6, ground: 0x3d4a6b, fill: 1.95, night: true },
  dunes: { haze: 0xf2cfa2, top: 0x6fa3cf, sun: 0xffdca8, power: 3.3, sky: 0xd6e2f2, ground: 0xb87a4e, fill: 1.4 },
  pass: { haze: 0xe9dcd8, top: 0x86a6d2, sun: 0xffd2b0, power: 3, sky: 0xc9dcfa, ground: 0x7f8798, fill: 1.7 },
};
/** Где дымка начинается и где скрывает всё, метры. */
const HAZE = [90, CHASE_FAR * 0.9] as const;
/** Горизонт в кадре вида сзади, доля высоты снизу. Небо темнеет от него вверх. */
const HORIZON = 0.62;
const ROWS = 64;

/** Небо и дымка для вида, где виден горизонт. Остальным видам они не нужны. */
export class Sky {
  readonly fog = new THREE.Fog(0xffffff, ...HAZE);
  readonly texture: THREE.DataTexture;

  constructor() {
    this.texture = new THREE.DataTexture(new Uint8Array(ROWS * 4), 1, ROWS);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
  }

  setTheme(theme: TrackDef["theme"]): void {
    const { haze, top } = MOODS[theme];
    this.fog.color.setHex(haze);
    const data = this.texture.image.data as Uint8Array;
    for (let i = 0; i < ROWS; i++) {
      const up = smoothstep(HORIZON, 1.15, i / (ROWS - 1));
      const [r, g, b] = mixRgb(hexRgb(haze), hexRgb(top), up);
      data.set([r, g, b].map((v) => Math.round(v * 255)), i * 4);
      data[i * 4 + 3] = 255;
    }
    this.texture.needsUpdate = true;
  }
}
