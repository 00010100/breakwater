import type { FromPlayer, FromServer } from "../../online/room";

/** Паузы между попытками вернуться, мс. Последняя повторяется. */
const RETRY_MS = [250, 500, 1000, 2000, 3000];
const PING_MS = 1000;
/** Столько от сервера ни слова — соединение мёртвое, даже если браузер ещё не заметил, мс. */
const SILENCE_MS = 4000;

export interface LinkEvents {
  /** Соединились или вернулись: пора представиться. */
  open(): void;
  message(message: FromServer): void;
  snapshot(bytes: Uint8Array): void;
  /** Связь пропала, link уже пробует вернуться. */
  lost(): void;
}

/** Адрес сокета рядом со страницей: с телефона в Wi-Fi он тоже верный. */
const address = (at: { protocol: string; host: string } = location): string => `${at.protocol === "https:" ? "wss" : "ws"}://${at.host}/ws`;

/**
 * Соединение с сервером живых гонок. Само возвращается после обрыва и меряет
 * время пути. lag добавляет задержку туда и обратно, чтобы проверить игру на
 * плохой связи, сидя за одним компьютером.
 */
export class Link {
  /** Время пути до сервера и обратно, секунды. */
  delay = 0.1;
  private socket: WebSocket | null = null;
  private readonly events: LinkEvents;
  private readonly lag: number;
  private tries = 0;
  /** Время пути после соединения уже измерено хотя бы раз. */
  private measured = false;
  private closed = false;
  private heardAt = 0;
  private readonly pulse: ReturnType<typeof setInterval>;
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(events: LinkEvents, lag = 0) {
    this.events = events;
    this.lag = lag;
    this.pulse = setInterval(() => this.beat(), PING_MS);
    this.connect();
  }

  get open(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private connect(): void {
    const socket = new WebSocket(address());
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.heardAt = performance.now();
    const mine = (work: () => void) => () => {
      if (this.socket === socket && !this.closed) work();
    };
    socket.onopen = mine(() => {
      this.measured = false;
      this.events.open();
      this.beat();
    });
    socket.onmessage = ({ data }) => {
      this.heardAt = performance.now();
      this.late(mine(() => this.read(data as string | ArrayBuffer)));
    };
    socket.onclose = mine(() => this.lose());
  }

  /** Половина добавленной задержки в каждую сторону. Порядок писем при этом сохраняется. */
  private late(work: () => void): void {
    if (this.lag > 0) setTimeout(work, this.lag / 2);
    else work();
  }

  private read(data: string | ArrayBuffer): void {
    if (typeof data !== "string") return this.events.snapshot(new Uint8Array(data));
    const message = JSON.parse(data) as FromServer;
    if (message.t === "pong") {
      const took = (performance.now() - message.at) / 1000;
      // Одна задержавшаяся весточка не меняет оценку сразу.
      this.delay = this.measured ? this.delay + (took - this.delay) * 0.3 : took;
      this.measured = true;
      this.tries = 0;
      return;
    }
    this.events.message(message);
  }

  private beat(): void {
    if (!this.socket) return;
    if (performance.now() - this.heardAt > SILENCE_MS) return this.lose();
    if (this.open) this.say({ t: "ping", at: performance.now() });
  }

  private lose(): void {
    const { socket } = this;
    this.socket = null;
    socket?.close();
    const wait = RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)];
    this.tries += 1;
    this.events.lost();
    this.retry = setTimeout(() => this.connect(), wait);
  }

  say(message: FromPlayer): void {
    this.post(JSON.stringify(message));
  }

  post(data: string | Uint8Array<ArrayBuffer>): void {
    const { socket } = this;
    this.late(() => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(data);
    });
  }

  close(): void {
    this.closed = true;
    clearInterval(this.pulse);
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = null;
  }
}
