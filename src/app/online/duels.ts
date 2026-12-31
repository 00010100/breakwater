import type { CarId } from "../../game/content/cars";
import type { PaintId } from "../../game/content/paints";
import type { TrackId } from "../../game/content/tracks";
import type { CarLevels } from "../../game/content/upgrades";
import { toBase64 } from "../../online/inputs";
import type { AttemptReply, Challenge } from "../../online/protocol";
import type { AccountDesk } from "./account";
import type { Api } from "./api";

/** Заезд на время: на чём, где и что нажимали. */
export interface TrialRecord {
  track: TrackId;
  car: CarId;
  levels: CarLevels;
  paint: PaintId;
  /** Время на экране. Сервер считает своё. */
  time: number;
  best: number;
  inputs: Uint8Array;
}

/** Вызовы друзьям: открыть по ссылке, проехать, бросить свой. */
export class Duels {
  /** Открытый вызов. null — заезд на время без соперника. */
  challenge: Challenge | null = null;
  private readonly api: Api;
  private readonly desk: AccountDesk;

  constructor(api: Api, desk: AccountDesk) {
    this.api = api;
    this.desk = desk;
  }

  async open(id: string): Promise<void> {
    await this.known();
    this.challenge = await this.api.get<Challenge>(`challenges/${id}`);
  }

  close(): void {
    this.challenge = null;
  }

  /** Бросить вызов только что проеханным заездом. */
  async create({ track, car, levels, paint, inputs, time }: TrialRecord): Promise<AttemptReply> {
    await this.known();
    return this.accept(time, await this.api.post<AttemptReply>("challenges", { track, car, levels, paint, inputs: toBase64(inputs) }));
  }

  /** Отправить заезд по открытому вызову. */
  async attempt(id: string, { paint, inputs, time }: TrialRecord): Promise<AttemptReply> {
    await this.known();
    return this.accept(time, await this.api.post<AttemptReply>(`challenges/${id}/attempts`, { paint, inputs: toBase64(inputs) }));
  }

  private accept(shown: number, reply: AttemptReply): AttemptReply {
    // Физика одна и та же, поэтому расхождение значит ошибку в игре, а не у игрока.
    if (Math.abs(reply.time - shown) > 1e-6) console.warn(`Сервер посчитал ${reply.time}, на экране было ${shown}`);
    this.challenge = reply.challenge;
    return reply;
  }

  /** Имя в таблице даёт сервер, поэтому сначала входим. */
  private async known(): Promise<void> {
    if (!this.desk.account) await this.desk.enter();
  }
}
