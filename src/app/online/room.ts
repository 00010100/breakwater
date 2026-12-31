import type { TrackId } from "../../game/content/tracks";
import type { Door, FromServer, Look, QueueView, RoomRefusal, RoomRules, RoomView } from "../../online/room";
import { PROTOCOL } from "../../online/room";
import { SIM_VERSION } from "../../online/rules";
import type { Store } from "../store";
import type { TrackKit } from "../tracks";
import type { AccountDesk } from "./account";
import type { Api } from "./api";
import type { NetOptions } from "./invite";
import { Link } from "./link";
import { NetRace } from "./netRace";

/** Номер вкладки: по нему сервер отличает возврат после обрыва от второго окна. */
const TAB_KEY = "breakwater.tab";
const randomTab = (): string => Array.from({ length: 3 }, () => Math.random().toString(36).slice(2, 10)).join("");

/** Что нужно комнате от игры. */
export interface RoomHost {
  /** Собрать трассу и вернуть её вместе с линиями. */
  prepare(track: TrackId): Promise<TrackKit>;
  /** Заезд готов: показать его. */
  begin(race: NetRace): void;
  /** В комнате что-то изменилось. */
  changed(): void;
  /** Из комнаты вышли не по своей воле. track — трасса не загрузилась. */
  closed(reason: RoomRefusal | "track"): void;
}

/** Куда не пустили, но можно попасть, если игрок согласится. */
export interface Blocked {
  /** elsewhere — место открыто в другом окне, racing — профиль едет в другой комнате. */
  reason: "elsewhere" | "racing";
  code: string | null;
  door: Door;
}

/** Комната глазами игры: связь, очередь, места и текущий заезд. */
export class Table {
  room: RoomView | null = null;
  /** Ждём соперников в быстрой игре. */
  queue: QueueView | null = null;
  race: NetRace | null = null;
  blocked: Blocked | null = null;
  /** Связь с сервером есть. */
  online = false;
  /** Когда заезд закончат за последнего, мс по часам страницы. */
  private limitAt: number | null = null;
  private link: Link | null = null;
  private door: Door | null = null;
  private look: Look | null = null;
  private takeover = false;
  /** Номер заезда, трасса которого сейчас собирается. */
  private preparing = 0;
  private readonly tab: string;
  private readonly api: Api;
  private readonly desk: AccountDesk;
  private readonly host: RoomHost;
  private readonly options: NetOptions;

  /** memory помнит вкладка, а не браузер: два окна рядом — это два окна. */
  constructor(api: Api, desk: AccountDesk, memory: Store, host: RoomHost, options: NetOptions) {
    this.api = api;
    this.desk = desk;
    this.host = host;
    this.options = options;
    this.tab = memory.read(TAB_KEY) ?? randomTab();
    memory.write(TAB_KEY, this.tab);
  }

  /** Войти в комнату, открыть новую или встать в очередь. takeover — забрать место у другого окна. */
  async enter(door: Door, look: Look, takeover = false): Promise<void> {
    this.leave();
    if (!this.desk.account) await this.desk.enter();
    Object.assign(this, { door, look, takeover });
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

  /** Уже в комнате или на пути в неё. */
  get busy(): boolean {
    return this.link !== null;
  }

  /** Время пути до сервера и обратно, секунды. */
  get delay(): number {
    return this.link?.delay ?? 0;
  }

  /** Сколько секунд осталось последнему на трассе. null — предела ещё нет. */
  get limit(): number | null {
    return this.limitAt === null ? null : Math.max(0, (this.limitAt - performance.now()) / 1000);
  }

  private greet(): void {
    const { api, door, look, link, tab, takeover } = this;
    if (!door || !look || !link || !api.token) return;
    link.say({ t: "hello", token: api.token, sim: SIM_VERSION, proto: PROTOCOL, tab, door, look, takeover });
  }

  private hear(m: FromServer): void {
    switch (m.t) {
      case "news":
        if (this.race && this.race.n === this.room?.start?.n) this.race.hear(m);
        return;
      case "limit":
        this.limitAt = performance.now() + m.seconds * 1000;
        return;
      case "queue":
        this.queue = { people: m.people, waited: m.waited, offer: m.offer, agreed: m.agreed, mine: m.mine };
        this.online = true;
        return this.host.changed();
      case "no":
        return this.refused(m.reason, m.code ?? null);
      case "room": {
        const { t: _, ...room } = m;
        return this.seated(room);
      }
      default:
    }
  }

  private refused(reason: RoomRefusal, code: string | null): void {
    const { door } = this;
    this.drop();
    if ((reason === "elsewhere" || reason === "racing") && door) this.blocked = { reason, code, door };
    this.host.closed(reason);
  }

  private seated(room: RoomView): void {
    if (!this.door) return;
    const { start } = room;
    if (this.room?.start?.n !== start?.n || room.result) this.limitAt = null;
    this.room = room;
    this.queue = null;
    this.online = true;
    // Дальше возвращаемся уже в эту комнату, и место в ней наше.
    this.door = { to: "code", code: room.code };
    this.takeover = false;
    const fresh = start !== null && this.race?.n !== start.n;
    if (fresh && (room.phase === "loading" || (room.phase === "race" && !room.result))) {
      if (this.car >= 0) void this.prepare(room);
      else this.forgetRace();
    }
    this.host.changed();
  }

  /** Номер моей машины в заезде. −1 — этот заезд идёт без меня. */
  private get car(): number {
    return this.room?.start?.entrants.findIndex((e) => !e.bot && e.seat === this.room!.you) ?? -1;
  }

  private forgetRace(): void {
    this.race?.dispose();
    this.race = null;
  }

  private async prepare({ start, code }: RoomView): Promise<void> {
    if (!start || this.preparing === start.n) return;
    this.preparing = start.n;
    try {
      const { track } = await this.host.prepare(start.track);
      // Пока трасса собиралась, вышли или начался другой заезд.
      if (this.room?.code !== code || this.room.start?.n !== start.n) return;
      this.race?.dispose();
      this.race = new NetRace(track, start, this.car, (inputs) => this.link?.post(inputs));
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

  ready(on: boolean, look: Look): void {
    this.look = look;
    this.link?.say({ t: "ready", ready: on, look });
  }

  /** Условия меняет только хозяин: остальным сервер откажет. */
  setRules(rules: RoomRules): void {
    this.link?.say({ t: "rules", rules });
  }

  /** Ехать с ботами, не дожидаясь четвёртого. */
  agree(): void {
    this.link?.say({ t: "bots" });
  }

  /** Остался на трассе последним и не хочет доезжать. */
  retire(): void {
    this.link?.say({ t: "retire" });
  }

  /** Отложить кубок: комната закроется, серия сохранится. */
  later(): void {
    this.link?.say({ t: "later" });
  }

  /** Выйти самому. */
  leave(): void {
    if (this.room || this.queue) this.link?.say({ t: "leave" });
    this.drop();
  }

  private drop(): void {
    const { link } = this;
    this.link = null;
    // Письмо о выходе ещё в пути.
    if (link) setTimeout(() => link.close(), this.options.lag + 50);
    this.forgetRace();
    Object.assign(this, { room: null, queue: null, door: null, look: null, blocked: null, limitAt: null, online: false });
  }
}
