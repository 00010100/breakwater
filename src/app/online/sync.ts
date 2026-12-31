import { toBase64 } from "../../online/inputs";
import { applyOp, type Op } from "../../online/ops";
import { SIM_VERSION } from "../../online/rules";
import type { CupId } from "../../game/content/cups";
import type { TrackId } from "../../game/content/tracks";
import type { Me, RaceReward, RaceTape, RaceTicket, ServerProfile } from "../../online/protocol";
import { Profile, repairProfile } from "../profile";
import type { Store } from "../store";
import { type Api, ApiError } from "./api";

/** Законченные гонки, которые сервер ещё не подтвердил: переживают перезагрузку. */
const KEY = "breakwater.unsent";
const UNSENT_LIMIT = 10;

interface Unsent extends RaceTape {
  race: string;
}

/** Действия, которые стоят денег. Без ответа сервера их нет. */
const PAID: readonly Op["type"][] = ["buyCar", "upgradePart", "buyModule", "upgradeModule"];
const randomId = (): string => Array.from({ length: 2 }, () => Math.random().toString(36).slice(2, 12).padEnd(10, "0")).join("");

/** saved — сервер всё подтвердил, waiting — что-то ещё не дошло. */
export type SyncState = "saved" | "waiting";

/**
 * Профиль, который ведёт сервер. Покупка сразу видна на экране, а запрос идёт
 * следом по одному. Если сервер ответил иначе, верен его ответ.
 */
export class ServerSync {
  readonly profile: Profile;
  private readonly api: Api;
  private readonly store: Store;
  /** Последнее, что сервер подтвердил. */
  private confirmed: ServerProfile;
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  /** Сервер на последний запрос не ответил. */
  private offline = false;
  /** Выбор трассы, цвета и машины, сделанный без связи: уйдёт, когда она вернётся. */
  private parked: Op[] = [];
  /** Когда сервер отвечал в последний раз, мс. */
  savedAt = Date.now();
  /** Профиль на экране пришлось поправить. error — почему, null — просто пришёл ответ. */
  private readonly onChange: (error: ApiError | null) => void;

  constructor(api: Api, store: Store, me: Me, onChange: (error: ApiError | null) => void) {
    this.api = api;
    this.store = store;
    this.confirmed = me.profile;
    this.profile = Profile.of(me.profile.data);
    this.onChange = onChange;
  }

  get state(): SyncState {
    return this.waiting > 0 || this.offline || this.parked.length > 0 || this.unsent().length > 0 ? "waiting" : "saved";
  }

  /** Связи нет: покупка сейчас не подтвердится. */
  get cutOff(): boolean {
    return this.offline;
  }

  /** Действие игрока. false — нельзя, запроса не было. */
  act(op: Op): boolean {
    const before = JSON.stringify(this.profile.data);
    if (!applyOp(this.profile, op)) return false;
    // Выбрали то, что и так стоит.
    if (JSON.stringify(this.profile.data) === before) return true;
    this.post(op);
    return true;
  }

  private post(op: Op): void {
    const id = randomId();
    const request = () => this.api.post<ServerProfile>("me/ops", { version: this.confirmed.version, op, id });
    void this.send(async () => {
      try {
        return await request();
      } catch (error) {
        // Ответ мог потеряться уже после покупки: повтор с тем же номером второй раз денег не спишет.
        if (error instanceof ApiError && error.reason === "offline") return await request();
        throw error;
      }
    }).then(
      (profile) => this.settle(profile),
      (error: unknown) => {
        if (error instanceof ApiError && error.reason === "offline" && !PAID.includes(op.type)) this.park(op);
        else this.fail(error);
      },
    );
  }

  /** Выбор без денег остаётся на экране и ждёт связи. Важен только последний такой же. */
  private park(op: Op): void {
    this.parked = [...this.parked.filter((p) => p.type !== op.type), op];
    this.onChange(null);
  }

  /** Билет на гонку: без него награды не будет. */
  ticket(goal: { track: TrackId } | { cup: CupId }, drift = false): Promise<RaceTicket> {
    return this.send(() => this.api.post<RaceTicket>("races", { ...goal, sim: SIM_VERSION, drift }));
  }

  /** Гонка закончена или брошена последним. Итог уже виден на экране, здесь его подтверждает сервер. */
  async finish(ticket: RaceTicket, inputs: Uint8Array, retired = false): Promise<void> {
    this.remember({ race: ticket.id, inputs: toBase64(inputs), ...(retired && { retired }) });
    await this.deliver();
  }

  /** Отправить всё, что не ушло раньше. Повтор безопасен: одна гонка платит один раз. */
  async deliver(): Promise<void> {
    for (const { race, ...tape } of this.unsent()) {
      try {
        const { profile } = await this.send(() => this.api.post<RaceReward>(`races/${race}/finish`, tape));
        this.forget(race);
        this.settle(profile);
      } catch (error) {
        const lost = error instanceof ApiError && error.reason !== "offline" && error.reason !== "busy" && error.reason !== "server";
        if (lost) this.forget(race);
        this.fail(error);
        if (!lost) return;
      }
    }
  }

  /** Забрать свежий профиль: его могли изменить в другом окне. */
  async refresh(): Promise<void> {
    this.settle((await this.send(() => this.api.get<Me>("me"))).profile);
  }

  private send<T>(request: () => Promise<T>): Promise<T> {
    this.waiting += 1;
    const answer = this.queue.then(request);
    this.queue = answer.then(
      () => {
        this.waiting -= 1;
        this.heard();
      },
      (error: unknown) => {
        this.waiting -= 1;
        this.offline = error instanceof ApiError && error.reason === "offline";
        if (!this.offline) this.heard();
      },
    );
    return answer;
  }

  /** Сервер ответил: отложенное без связи уходит следом. */
  private heard(): void {
    this.offline = false;
    this.savedAt = Date.now();
    const { parked } = this;
    this.parked = [];
    for (const op of parked) this.post(op);
  }

  /** Пока в очереди есть запросы, на экране остаётся то, что игрок уже сделал. */
  private settle(profile: ServerProfile): void {
    this.confirmed = profile;
    void this.queue.then(() => {
      if (this.waiting === 0) this.adopt(null);
    });
  }

  private fail(error: unknown): void {
    const known = error instanceof ApiError ? error : new ApiError("server");
    // Сервер приложил свой профиль: он новее нашего.
    if (known.body.profile) this.confirmed = known.body.profile as ServerProfile;
    this.adopt(known);
  }

  private adopt(error: ApiError | null): void {
    this.profile.data = repairProfile(this.confirmed.data);
    for (const op of this.parked) applyOp(this.profile, op);
    this.onChange(error);
  }

  private unsent(): Unsent[] {
    try {
      const list: unknown = JSON.parse(this.store.read(KEY) ?? "[]");
      return Array.isArray(list) ? list.filter((u: Unsent) => typeof u?.race === "string" && typeof u.inputs === "string") : [];
    } catch {
      return [];
    }
  }

  private remember(item: Unsent): void {
    this.store.write(KEY, JSON.stringify([...this.unsent(), item].slice(-UNSENT_LIMIT)));
  }

  private forget(race: string): void {
    this.store.write(KEY, JSON.stringify(this.unsent().filter((u) => u.race !== race)));
  }
}
