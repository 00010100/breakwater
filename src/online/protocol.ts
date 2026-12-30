import type { ProfileData } from "../app/profile";
import type { CarId } from "../game/content/cars";
import type { PaintId } from "../game/content/paints";
import type { LevelId } from "../game/content/rivals";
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
  /** Версия физики. У игры и сервера она должна совпадать. */
  sim: number;
}

/** Билет на гонку: награда будет только за гонку с этим зерном. */
export interface RaceTicket {
  id: string;
  seed: number;
  /** Где едем: в кубке трассу называет сервер. */
  track: TrackId;
  /** Сложность соперников: её тоже называет сервер. */
  level: LevelId;
  /** Номер кубка, в который идёт эта гонка. Обычная гонка — null. */
  cup: string | null;
  /** Разрешён ли в этой гонке дрифт: сервер повторит её с тем же. */
  drift: boolean;
}

/** Запись законченной гонки. */
export interface RaceTape {
  /** Нажатия, base64. */
  inputs: string;
  /** Игрок бросил гонку, когда все соперники уже доехали. */
  retired?: boolean;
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

// ─── Вызовы ─────────────────────────────────────────────────────────────

/** Заезд на время. Времени здесь нет: сервер считает его сам по нажатиям. */
export interface NewRun {
  paint: PaintId;
  /** Запись нажатий, base64. */
  inputs: string;
}

/** Условия вызова: у всех одна трасса и одна машина с теми же деталями. */
export interface NewChallenge extends NewRun {
  track: TrackId;
  car: CarId;
  levels: CarLevels;
}

export interface ChallengeLine {
  name: string;
  time: number;
  me: boolean;
}

export interface GhostData extends ChallengeLine {
  paint: PaintId;
  /** Время на каждых воротах. */
  splits: number[];
  /** Где он ехал, base64: читает Ghost. */
  points: string;
}

export interface Challenge {
  id: string;
  /** Кто бросил вызов. */
  by: string;
  track: TrackId;
  car: CarId;
  levels: CarLevels;
  rules: string;
  /** Условия с тех пор не менялись, время можно сравнивать. */
  open: boolean;
  /** Лучшее время каждого, быстрые сверху. */
  table: ChallengeLine[];
  /** За кем ехать: лучший из чужих, а пока их нет — свой заезд. */
  ghost: GhostData | null;
}

export interface AttemptReply {
  time: number;
  /** Своё прежнее время побито. */
  improved: boolean;
  challenge: Challenge;
}
