import { type Commands, createCommands } from "../game/sim/types";

// Запись заезда: что игрок нажимал на каждом такте. По ней сервер повторяет
// заезд сам и не верит на слово ни времени, ни месту.
//
// Одинаковые такты подряд пишутся один раз: байт руля, байт кнопок и сколько
// тактов это держалось. Полторы минуты с клавиатуры — около килобайта.

const FLAG = { brake: 1, reset: 2, fire: 4, trap: 8, boost: 16, dump: 32 } as const;
/** Все кнопки сразу: больше этого байт кнопок не бывает. */
export const ALL_FLAGS = 63;
const STEER_STEPS = 127;
/** Длиннее заездов не бывает: 10 минут. Дальше запись не читаем. */
export const MAX_TICKS = 60 * 600;

/** Руль с точностью записи. Повтор обязан получить ровно то же число, что и заезд. */
export const roundSteer = (steer: number): number =>
  // + 0 убирает минус у нуля: в записи его нет.
  Math.round(Math.min(1, Math.max(-1, steer)) * STEER_STEPS) / STEER_STEPS + 0;

export const packFlags = (c: Commands): number =>
  (c.brake ? FLAG.brake : 0) | (c.reset ? FLAG.reset : 0) | (c.fire ? FLAG.fire : 0) | (c.trap ? FLAG.trap : 0) | (c.boost ? FLAG.boost : 0) | (c.dump ? FLAG.dump : 0);

export function unpackFlags(flags: number, out: Commands): void {
  out.brake = (flags & FLAG.brake) !== 0;
  out.reset = (flags & FLAG.reset) !== 0;
  out.fire = (flags & FLAG.fire) !== 0;
  out.trap = (flags & FLAG.trap) !== 0;
  out.boost = (flags & FLAG.boost) !== 0;
  out.dump = (flags & FLAG.dump) !== 0;
}

export const packSteer = (steer: number): number => Math.round(steer * STEER_STEPS);
export const unpackSteer = (byte: number): number => byte / STEER_STEPS;

/** Пишет команды игрока. Вызывать на каждом такте, пока он не финишировал. */
export class InputTape {
  private readonly bytes: number[] = [];
  private steer = 0;
  private flags = 0;
  private run = 0;
  ticks = 0;

  /** Округляет руль прямо в команде: заезд и запись видят одно и то же. */
  push(c: Commands): void {
    c.steer = roundSteer(c.steer);
    const steer = packSteer(c.steer);
    const flags = packFlags(c);
    if (this.run > 0 && (steer !== this.steer || flags !== this.flags)) this.flush();
    this.steer = steer;
    this.flags = flags;
    this.run += 1;
    this.ticks += 1;
  }

  private flush(): void {
    this.bytes.push(this.steer & 0xff, this.flags);
    // Длина по 7 бит, старший бит — продолжение.
    let n = this.run;
    while (n > 0x7f) {
      this.bytes.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    this.bytes.push(n);
    this.run = 0;
  }

  encode(): Uint8Array {
    if (this.run > 0) this.flush();
    return Uint8Array.from(this.bytes);
  }
}

/** Читает запись по тактам. Испорченная запись бросает ошибку. */
export class InputReader {
  readonly commands = createCommands();
  private readonly bytes: Uint8Array;
  private at = 0;
  private left = 0;
  private read = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  /** Команды следующего такта. null — запись кончилась. */
  next(): Commands | null {
    if (this.left === 0) {
      if (this.at >= this.bytes.length) return null;
      const steer = (this.byte() << 24) >> 24;
      if (Math.abs(steer) > STEER_STEPS) throw new RangeError("Руль вне шкалы");
      const flags = this.byte();
      if (flags > ALL_FLAGS) throw new RangeError("Неизвестная кнопка");
      let run = 0;
      let shift = 0;
      let b: number;
      do {
        if (shift > 14) throw new RangeError("Слишком длинный отрезок");
        b = this.byte();
        run |= (b & 0x7f) << shift;
        shift += 7;
      } while (b & 0x80);
      if (run === 0) throw new RangeError("Пустой отрезок");
      this.commands.steer = unpackSteer(steer);
      unpackFlags(flags, this.commands);
      this.left = run;
    }
    this.left -= 1;
    this.read += 1;
    if (this.read > MAX_TICKS) throw new RangeError("Слишком длинная запись");
    return this.commands;
  }

  private byte(): number {
    if (this.at >= this.bytes.length) throw new RangeError("Запись оборвана");
    return this.bytes[this.at++];
  }
}

const CHUNK = 0x8000;

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += CHUNK) text += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(text);
}

export const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
