import { atan2, cos, sin } from "../game/sim/math";
import { SIM_DT } from "../game/sim/sim";
import type { CarState } from "../game/sim/types";

// Призрак: где машина была 20 раз в секунду. Столкновений у него нет, картинка
// едет по записи, поэтому старый призрак живёт и после правок физики.

/** Через сколько тактов записывается точка. */
export const GHOST_STEP = 3;
const POINT_BYTES = 7;
/** Точность места: 2 см. Числа на два байта, трассы помещаются с запасом. */
const GRID = 50;
const ANGLE = 32767 / Math.PI;
const STEER = 127;

export type GhostPose = Pick<CarState, "x" | "y" | "heading" | "steer" | "vx" | "vy">;

export class GhostWriter {
  private readonly points: number[][] = [];
  private tick = 0;

  /** Вызывать на каждом такте гонки, начиная со стартового сигнала. */
  push({ x, y, heading, steer }: CarState): void {
    if (this.tick++ % GHOST_STEP === 0) this.points.push([x, y, atan2(sin(heading), cos(heading)), steer]);
  }

  encode(): Uint8Array {
    const out = new DataView(new ArrayBuffer(this.points.length * POINT_BYTES));
    this.points.forEach(([x, y, heading, steer], i) => {
      const at = i * POINT_BYTES;
      out.setInt16(at, Math.round(x * GRID));
      out.setInt16(at + 2, Math.round(y * GRID));
      out.setInt16(at + 4, Math.round(heading * ANGLE));
      out.setInt8(at + 6, Math.round(steer * STEER));
    });
    return new Uint8Array(out.buffer);
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class Ghost {
  /** Сколько секунд записано. */
  readonly seconds: number;
  private readonly view: DataView;
  private readonly count: number;

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.count = Math.floor(bytes.byteLength / POINT_BYTES);
    this.seconds = Math.max(0, this.count - 1) * GHOST_STEP * SIM_DT;
  }

  private point(i: number): GhostPose {
    const at = Math.min(this.count - 1, i) * POINT_BYTES;
    const { view } = this;
    return {
      x: view.getInt16(at) / GRID,
      y: view.getInt16(at + 2) / GRID,
      heading: view.getInt16(at + 4) / ANGLE,
      steer: view.getInt8(at + 6) / STEER,
      vx: 0,
      vy: 0,
    };
  }

  /** Где призрак через столько секунд после старта. null — записи нет или она кончилась. */
  at(seconds: number): GhostPose | null {
    if (this.count === 0 || seconds > this.seconds) return null;
    const step = GHOST_STEP * SIM_DT;
    const f = Math.max(0, seconds) / step;
    const i = Math.floor(f);
    const a = this.point(i);
    const b = this.point(i + 1);
    const t = f - i;
    const turn = b.heading - a.heading;
    return {
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      heading: a.heading + Math.atan2(Math.sin(turn), Math.cos(turn)) * t,
      steer: lerp(a.steer, b.steer, t),
      vx: (b.x - a.x) / step,
      vy: (b.y - a.y) / step,
    };
  }
}
