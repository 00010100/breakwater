import { type Features, OFFLINE } from "../../online/features";
import type { Account, Health, Me, SeriesLine, Session } from "../../online/protocol";
import { SIM_VERSION } from "../../online/rules";
import type { ProfileData } from "../profile";
import type { Store } from "../store";
import { type Api, ApiError } from "./api";

const KEY = "breakwater.account";
/** Ключ гостя, который играл здесь до входа в другой профиль: к нему можно вернуться. */
const GUEST_KEY = "breakwater.account.guest";

/** С чем Telegram открыл игру. */
export interface TelegramLaunch {
  /** Подписанные данные игрока: их проверяет сервер. */
  initData: string;
  /** Что стояло в ссылке после startapp=. */
  start: string;
}

/**
 * Кто играет, глазами сервера. В браузере это гость: ключ создаётся при первом
 * обращении и лежит рядом с настройками. В Telegram игрока называет подпись.
 */
export class AccountDesk {
  account: Account | null = null;
  /** Что сервер разрешает этому игроку. Без сервера сетевого нет. */
  features: Features = OFFLINE;
  /** Что лежит на сервере, даже если открыт прогресс этого устройства. */
  kept: ProfileData | null = null;
  /** Начатые сетевые кубки и рейтинг: приходят вместе с профилем. */
  series: SeriesLine[] = [];
  rating: number | null = null;
  /** Работает ли вход через Telegram в обычном браузере. */
  loginReady = false;
  /** Может ли сервер проверить вход из Telegram. null — ещё не спрашивали. */
  telegramReady: boolean | null = null;
  readonly launch: TelegramLaunch | null;
  private readonly api: Api;
  private readonly store: Store;
  private entering: Promise<Me> | null = null;

  constructor(api: Api, store: Store, launch: TelegramLaunch | null) {
    this.api = api;
    this.store = store;
    this.launch = launch;
    api.token = store.read(KEY);
  }

  /** Прямо сейчас спрашиваем сервер. */
  get asking(): boolean {
    return this.entering !== null;
  }

  /** Войти и забрать профиль. Одновременные просьбы получают один ответ. */
  enter(): Promise<Me> {
    this.entering ??= this.signIn().finally(() => (this.entering = null));
    return this.entering;
  }

  private async signIn(): Promise<Me> {
    const { api, launch } = this;
    const { telegram, login, profile, sim } = await api.get<Health>("health");
    if (sim !== SIM_VERSION) throw new ApiError("old-rules");
    this.telegramReady = telegram;
    this.loginReady = login;
    if (!profile) throw new ApiError("off");
    // Подпись Telegram важнее старого ключа: на одном телефоне бывает два аккаунта.
    if (launch && this.telegramReady) this.keep(await api.post<Session>("session/telegram", { initData: launch.initData }));
    if (!api.token) this.keep(await api.post<Session>("session/guest"));
    try {
      return this.meet(await api.get<Me>("me"));
    } catch (error) {
      if (!(error instanceof ApiError) || error.reason !== "unauthorized") throw error;
      // Базу стёрли или ключ чужой: начинаем новым гостем.
      this.keep(await api.post<Session>("session/guest"));
      return this.meet(await api.get<Me>("me"));
    }
  }

  private keep({ token }: Session): void {
    this.api.token = token;
    this.store.write(KEY, token);
  }

  private meet(me: Me): Me {
    Object.assign(this, { account: me.account, kept: me.profile.data, features: me.features, series: me.series, rating: me.rating });
    return me;
  }

  /** Здесь до входа играл гость, и к нему можно вернуться. */
  get hasGuest(): boolean {
    return this.store.read(GUEST_KEY) !== null;
  }

  /** Войти кодом с другого устройства. */
  useCode = async (code: string): Promise<Me> => this.moveTo(await this.api.post<Session>("session/code", { code }));

  /** Вернулись со страницы Telegram с одноразовым билетом. */
  useTicket = async (ticket: string): Promise<Me> => this.moveTo(await this.api.post<Session>("session/ticket", { ticket }));

  /** Открыть другой профиль. Прежний гость не стирается: его ключ остаётся в браузере. */
  private async moveTo(session: Session): Promise<Me> {
    const before = this.api.token;
    if (before && !this.hasGuest && !this.account?.telegram) this.store.write(GUEST_KEY, before);
    this.keep(session);
    return this.meet(await this.api.get<Me>("me"));
  }

  /** Выйти и вернуться к прежнему гостю, а если его не было — к новому. */
  async signOut(): Promise<Me> {
    await this.api.remove("session");
    this.api.token = this.store.read(GUEST_KEY);
    this.store.remove(GUEST_KEY);
    if (this.api.token) this.store.write(KEY, this.api.token);
    else this.store.remove(KEY);
    return this.enter();
  }

  async rename(name: string): Promise<void> {
    if (!this.account) await this.enter();
    this.account = await this.api.patch<Account>("me", { name });
  }
}
