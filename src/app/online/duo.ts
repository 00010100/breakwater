import type { LevelId } from "../../game/content/rivals";
import type { TrackId } from "../../game/content/tracks";
import type { DuoCar, DuoRefusal, DuoRoom, FromServer } from "../../online/duo";
import { SIM_VERSION } from "../../online/rules";
import type { Store } from "../store";
import type { TrackKit } from "../tracks";
import type { AccountDesk } from "./account";
import type { Api } from "./api";
import type { DuoOptions } from "./invite";
import { Link } from "./link";
import { NetRace } from "./netRace";

const KEY = "breakwater.seat";

/** Что нужно комнате от игры. */
export interface DuoHost {
  /** Собрать трассу и вернуть её вместе с линиями. */
  prepare(track: TrackId): Promise<TrackKit>;
  /** Заезд готов: показать его. */
  begin(race: NetRace): void;
  /** В комнате что-то изменилось. */
  changed(): void;
  /** Из комнаты вышли не по своей воле. track — трасса не загрузилась. */
  closed(reason: DuoRefusal | "track"): void;
}

/** Комната на двоих глазами игры: связь, место за столом и текущий заезд. */
export class Duo {
  room: DuoRoom | null = null;
  race: NetRace | null = null;
  /** Связь с сервером есть. */
  online = false;
  private link: Link | null = null;
  private wanted: { code: string | null; track: TrackId; level: LevelId; car: DuoCar } | null = null;
  /** Номер заезда, трасса которого сейчас собирается. */
  private preparing = 0;
  private readonly api: Api;
  private readonly desk: AccountDesk;
  /** Место помнит вкладка, а не браузер: два окна рядом сидят на разных местах. */
  private readonly memory: Store;
  private readonly host: DuoHost;
  private readonly options: DuoOptions;

  constructor(api: Api, desk: AccountDesk, memory: Store, host: DuoHost, options: DuoOptions) {
    this.api = api;
    this.desk = desk;
    this.memory = memory;
    this.host = host;
    this.options = options;
  }

  /** Войти в комнату по коду. code null — открыть новую. */
  async enter(code: string | null, track: TrackId, level: LevelId, car: DuoCar): Promise<void> {
    this.leave();
    if (!this.desk.account) await this.desk.enter();
    this.wanted = { code, track, level, car };
    this.link = new Link(
      {
        open: () => this.greet(),
        message: (m) => this.hear(m),
        snapshot: (bytes) => {
          if (!this.race || this.race.n !== this.room?.start?.n) return;
          this.race.delay = this.delay;
          this.race.receive(bytes);
        },
        lost: () => {
          this.online = false;
          this.host.changed();
        },
      },
      this.options.lag,
    );
  }

  /** Время пути до сервера и обратно, секунды. */
  get delay(): number {
    return this.link?.delay ?? 0;
  }

  private greet(): void {
    const { api, wanted, link } = this;
    if (!wanted || !link || !api.token) return;
    const saved = JSON.parse(this.memory.read(KEY) ?? "null") as { code: string; key: string } | null;
    const key = saved && saved.code === wanted.code ? saved.key : null;
    link.say({ t: "hello", token: api.token, sim: SIM_VERSION, room: wanted.code, key, track: wanted.track, level: wanted.level, car: wanted.car });
  }

  private hear(m: FromServer): void {
    if (m.t === "news") {
      if (this.race && this.race.n === this.room?.start?.n) this.race.hear(m);
      return;
    }
    if (m.t === "no") {
      this.drop();
      return this.host.closed(m.reason);
    }
    if (m.t !== "room" || !this.wanted) return;
    const { t: _, ...room } = m;
    this.room = room;
    this.online = true;
    this.wanted.code = room.code;
    this.memory.write(KEY, JSON.stringify({ code: room.code, key: room.key }));
    if (room.phase !== "lobby" && room.start && this.race?.n !== room.start.n) void this.prepare(room);
    this.host.changed();
  }

  private async prepare({ start, you, code }: DuoRoom): Promise<void> {
    if (!start || this.preparing === start.n) return;
    this.preparing = start.n;
    try {
      const { track } = await this.host.prepare(start.track);
      // Пока трасса собиралась, вышли или начался другой заезд.
      if (this.room?.code !== code || this.room.start?.n !== start.n) return;
      this.race?.dispose();
      this.race = new NetRace(track, start, you, (inputs) => this.link?.post(inputs));
      this.race.view = this.options.view;
      this.race.delay = this.delay;
      this.host.begin(this.race);
      this.link?.say({ t: "loaded", n: start.n });
    } catch (error) {
      console.error(error);
      this.leave();
      this.host.closed("track");
    } finally {
      if (this.preparing === start.n) this.preparing = 0;
    }
  }

  ready(on: boolean, car: DuoCar): void {
    if (this.wanted) this.wanted.car = car;
    this.link?.say({ t: "ready", ready: on, car });
  }

  /** Выйти самому. */
  leave(): void {
    if (this.room) this.link?.say({ t: "leave" });
    this.drop();
  }

  private drop(): void {
    const { link } = this;
    this.link = null;
    // Письмо о выходе ещё в пути.
    if (link) setTimeout(() => link.close(), this.options.lag + 50);
    this.race?.dispose();
    this.race = null;
    this.room = null;
    this.wanted = null;
    this.online = false;
    this.memory.remove(KEY);
  }
}
