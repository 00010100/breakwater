import type { StateIO } from "../game/sim/state";
import { type Commands, createCommands } from "../game/sim/types";
import { ALL_FLAGS, packFlags, packSteer, unpackFlags, unpackSteer } from "./inputs";

// Двоичные сообщения живой гонки: нажатия к серверу и снимки от него.
// Всё остальное ходит текстом, его описывает room.ts.

/** Первый байт сообщения. */
export const WIRE = { inputs: 1, snapshot: 2 } as const;
/** Бит рядом с кнопками: машину ведёт автопилот. */
const AUTO = ALL_FLAGS + 1;
/** Столько тактов нажатий помещается в одно сообщение. */
export const MAX_BATCH = 120;
/** Нажатия с прошлого снимка не приходили. */
export const NO_MARGIN = -128;

export class StateWriter implements StateIO {
  readonly reading = false;
  private view = new DataView(new ArrayBuffer(2048));
  private at = 0;

  private take(size: number): number {
    const at = this.at;
    this.at += size;
    if (this.at > this.view.byteLength) {
      const more = new Uint8Array(this.view.byteLength * 2);
      more.set(new Uint8Array(this.view.buffer));
      this.view = new DataView(more.buffer);
    }
    return at;
  }

  num(v: number): number {
    const at = this.take(4);
    this.view.setFloat32(at, v);
    return v;
  }

  int(v: number): number {
    const at = this.take(2);
    this.view.setUint16(at, v);
    return v;
  }

  byte(v: number): number {
    const at = this.take(1);
    this.view.setUint8(at, v);
    return v;
  }

  flag(v: boolean): boolean {
    this.byte(v ? 1 : 0);
    return v;
  }

  /** Всё, что записано. */
  done(): Uint8Array<ArrayBuffer> {
    return new Uint8Array(this.view.buffer as ArrayBuffer).slice(0, this.at);
  }
}

/** Оборванный снимок бросает RangeError. */
export class StateReader implements StateIO {
  readonly reading = true;
  private readonly view: DataView;
  private at = 0;

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get left(): number {
    return this.view.byteLength - this.at;
  }

  num(): number {
    this.at += 4;
    return this.view.getFloat32(this.at - 4);
  }

  int(): number {
    this.at += 2;
    return this.view.getUint16(this.at - 2);
  }

  byte(): number {
    this.at += 1;
    return this.view.getUint8(this.at - 1);
  }

  flag(): boolean {
    return this.byte() !== 0;
  }
}

/** Что машина делала на такте снимка и кто её вёл. */
export interface Driven extends Commands {
  auto: boolean;
}

const writeCommands = (io: StateWriter, c: Commands, auto = false): void => {
  io.byte(packSteer(c.steer) & 0xff);
  io.byte(packFlags(c) | (auto ? AUTO : 0));
};

function readCommands(io: StateReader): Driven {
  const steer = (io.byte() << 24) >> 24;
  const flags = io.byte();
  if (steer < -127 || flags > (AUTO | ALL_FLAGS)) throw new RangeError("Нажатия вне шкалы");
  const out = { ...createCommands(), auto: (flags & AUTO) !== 0 };
  out.steer = unpackSteer(steer);
  unpackFlags(flags, out);
  return out;
}

/** Нажатия подряд, начиная с такта first. */
export function packInputs(first: number, commands: readonly Commands[]): Uint8Array<ArrayBuffer> {
  const io = new StateWriter();
  io.byte(WIRE.inputs);
  io.num(first);
  for (const c of commands) writeCommands(io, c);
  return io.done();
}

/** null — сообщение испорчено. */
export function unpackInputs(bytes: Uint8Array): { first: number; commands: Commands[] } | null {
  try {
    const io = new StateReader(bytes);
    if (io.byte() !== WIRE.inputs) return null;
    const first = io.num();
    if (!Number.isInteger(first) || first < 0 || io.left % 2 !== 0 || io.left > MAX_BATCH * 2) return null;
    const commands: Commands[] = [];
    while (io.left > 0) commands.push(readCommands(io));
    return { first, commands };
  } catch {
    return null;
  }
}

/** Начало снимка. Дальше идёт состояние заезда: его читает Simulation.sync. */
export interface SnapshotHead {
  /** За сколько тактов до нужного момента пришли последние нажатия этого игрока. */
  margin: number;
  driven: Driven[];
}

export function writeHead(io: StateWriter, { margin, driven }: SnapshotHead): void {
  io.byte(WIRE.snapshot);
  io.byte(Math.max(NO_MARGIN, Math.min(127, margin)) & 0xff);
  for (const d of driven) writeCommands(io, d, d.auto);
}

export function readHead(io: StateReader, cars: number): SnapshotHead {
  if (io.byte() !== WIRE.snapshot) throw new RangeError("Это не снимок");
  const margin = (io.byte() << 24) >> 24;
  return { margin, driven: Array.from({ length: cars }, () => readCommands(io)) };
}
