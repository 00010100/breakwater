import type { Account, Health, Me, Session } from "../../online/protocol";
import { SIM_VERSION } from "../../online/rules";
import type { Store } from "../store";
import { type Api, ApiError } from "./api";

const KEY = "breakwater.account";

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

  /** Войти и забрать профиль. Одновременные просьбы получают один ответ. */
  enter(): Promise<Me> {
    this.entering ??= this.signIn().finally(() => (this.entering = null));
    return this.entering;
  }

  private async signIn(): Promise<Me> {
    const { api, launch } = this;
    const { telegram, sim } = await api.get<Health>("health");
    if (sim !== SIM_VERSION) throw new ApiError("old-rules");
    this.telegramReady = telegram;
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
    this.account = me.account;
    return me;
  }

  async rename(name: string): Promise<void> {
    if (!this.account) await this.enter();
    this.account = await this.api.patch<Account>("me", { name });
  }
}
