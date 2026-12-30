import * as THREE from "three";
import type { TrackDef } from "../content/types";
import { CHASE_FAR } from "./camera";
import { hexRgb, mixRgb, smoothstep } from "./textures";

/** Цвет дымки у горизонта и неба над ней. */
const SKIES: Record<TrackDef["theme"], { haze: number; top: number }> = {
  port: { haze: 0xd4e2e6, top: 0x5ba3d6 },
  quarry: { haze: 0xecdcbc, top: 0x79b0d4 },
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
    const { haze, top } = SKIES[theme];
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
