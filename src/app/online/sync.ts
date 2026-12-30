import { toBase64 } from "../../online/inputs";
import { applyOp, type Op } from "../../online/ops";
import { SIM_VERSION } from "../../online/rules";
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
  /** Профиль на экране пришлось поправить. error — почему, null — просто пришёл ответ. */
  private readonly onChange: (error: ApiError | null) => void;

  constructor(api: Api, store: Store, me: Me, onChange: (error: ApiError | null) => void) {
    this.api = api;
    this.store = store;
    this.confirmed = me.profile;
    this.profile = Profile.of(me.profile.data);
    this.onChange = onChange;
  }

  /** Действие игрока. false — нельзя, запроса не было. */
  act(op: Op): boolean {
    const before = JSON.stringify(this.profile.data);
    if (!applyOp(this.profile, op)) return false;
    // Выбрали то, что и так стоит.
    if (JSON.stringify(this.profile.data) === before) return true;
    void this.send(() => this.api.post<ServerProfile>("me/ops", { version: this.confirmed.version, op })).then(
      (profile) => this.settle(profile),
      (error: unknown) => this.fail(error),
    );
    return true;
  }

  /** Билет на гонку: без него награды не будет. null — следующая гонка кубка. */
  ticket(track: string | null, drift = false): Promise<RaceTicket> {
    return this.send(() => this.api.post<RaceTicket>("races", { track, sim: SIM_VERSION, drift }));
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
      () => (this.waiting -= 1),
      () => (this.waiting -= 1),
    );
    return answer;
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
