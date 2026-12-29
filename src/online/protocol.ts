import type { ProfileData } from "../app/profile";
import type { CarId } from "../game/content/cars";
import type { PaintId } from "../game/content/paints";
import type { TrackId } from "../game/content/tracks";
import type { CarLevels } from "../game/content/upgrades";

// Что ходит между игрой и сервером по HTTP. Живой заезд описан в race/.

/** Почему сервер отказал. */
export type Refusal =
  | "unauthorized"
  | "bad-request"
  | "not-found"
  /** Профиль уже изменили в другом окне: сервер прислал свежий. */
  | "conflict"
  /** Не хватает денег, не куплено, больше некуда. */
  | "refused"
  /** По записи машина не доехала или запись не читается. */
  | "bad-run"
  /** Подпись Telegram не сошлась или устарела. */
  | "bad-signature"
  | "telegram-off"
  /** Физика или трасса с тех пор изменились. */
  | "old-rules"
  | "busy"
  | "server";

export interface Account {
  id: string;
  name: string;
  /** К профилю привязан Telegram. */
  telegram: boolean;
}

export interface Session {
  token: string;
  account: Account;
}

/** version растёт на единицу с каждым изменением профиля. */
export interface ServerProfile {
  version: number;
  data: ProfileData;
}

export interface Me {
  account: Account;
  profile: ServerProfile;
}

export interface Health {
  /** Сервер знает токен бота и может проверить вход из Telegram. */
  telegram: boolean;
}

/** Билет на гонку: награда будет только за гонку с этим зерном. */
export interface RaceTicket {
  id: string;
  seed: number;
  /** Где едем: в кубке трассу называет сервер. */
  track: TrackId;
}

export interface RaceReward {
  place: number;
  reward: number;
  profile: ServerProfile;
}

/** Что лежит в профиле: показать перед привязкой. */
export interface ProfileGist {
  name: string;
  credits: number;
  races: number;
  cars: number;
}

export interface LinkCode {
  code: string;
  /** Сколько секунд код ещё действует. */
  seconds: number;
}

/** Чей прогресс останется после привязки. */
export type Keep = "browser" | "telegram";
export type LinkChoice = Record<Keep, ProfileGist>;

export const NAME_LIMIT = 20;

export interface NewChallenge {
  track: TrackId;
  car: CarId;
  levels: CarLevels;
  paint: PaintId;
  /** Запись нажатий, base64. */
  inputs: string;
}
