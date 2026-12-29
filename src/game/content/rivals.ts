import type { CarId } from "./cars";
import type { FrontId, TrapId } from "./weapons";

/** Насколько хорошо едет бот. Стартовые гипотезы для тестов. */
export interface BotSkill {
  /** Доля предела сцепления, с которой бот проходит повороты. */
  pace: number;
  /** Насколько точно держит гоночную линию: 0 — едет по центру, 1 — идеально. */
  line: number;
  /** Через сколько секунд бот реагирует на соперников. */
  reaction: number;
  /** Сколько ошибок в среднем за 30 секунд, это примерно круг. */
  mistakes: number;
  /** Как часто выбирает длинную ветку развилки, 0–1. */
  longWay: number;
}

/** Как бот пользуется оружием. Заряды у всех одинаковые. */
export interface BotFight {
  front: FrontId;
  trap: TrapId;
  /** Сколько секунд держит цель на прицеле до выстрела. Цель это видит. */
  aim: number;
  /** Стреляет только на прямой. */
  straightOnly: boolean;
  /** Сколько зарядов не тратит на ракету. */
  reserve: number;
  /** Сколько секунд терпит преследователя, прежде чем сбросить ловушку. */
  tail: number;
  /** При стольких зарядах и меньше сворачивает на полосу подзарядки. -1 — никогда. */
  recharge: number;
  /** Шанс вовремя заметить ловушку на дороге, 0–1. */
  notice: number;
}

export interface TeamDef {
  id: string;
  name: string;
  color: number;
}

export interface RivalDef extends TeamDef {
  car: CarId;
  skill: BotSkill;
  fight: BotFight;
}

export const PLAYER: TeamDef = { id: "player", name: "Ти", color: 0xf5b70a };

/** Соперники от сильного к слабому. */
export const RIVALS: readonly RivalDef[] = [
  {
    id: "krab",
    name: "Краб",
    color: 0xd8432e,
    car: "skat",
    skill: { pace: 0.68, line: 0.6, reaction: 0.15, mistakes: 0.5, longWay: 0.1 },
    // Агрессор: бережёт ракету для прямой.
    fight: { front: "rocket", trap: "mine", aim: 0.5, straightOnly: true, reserve: 0, tail: 1.2, recharge: -1, notice: 0.85 },
  },
  {
    id: "yakir",
    name: "Якір",
    color: 0x3b7ddd,
    car: "buksyr",
    skill: { pace: 0.62, line: 0.45, reaction: 0.22, mistakes: 0.8, longWay: 0.35 },
    // Защитник: держит заряд на масло и льёт его под преследователя.
    fight: { front: "rocket", trap: "oil", aim: 0.7, straightOnly: false, reserve: 1, tail: 0.8, recharge: -1, notice: 0.75 },
  },
  {
    id: "baklan",
    name: "Баклан",
    color: 0x8fb82e,
    car: "shershen",
    skill: { pace: 0.56, line: 0.35, reaction: 0.3, mistakes: 1.2, longWay: 0.2 },
    // Технарь: с пустой батареей уходит на полосы подзарядки.
    fight: { front: "shotgun", trap: "mine", aim: 0.8, straightOnly: false, reserve: 0, tail: 0.8, recharge: 0, notice: 0.65 },
  },
];

/** Кто ведёт машину игрока после финиша. */
export const AUTOPILOT: BotSkill = { pace: 0.75, line: 0.8, reaction: 0.2, mistakes: 0, longWay: 0 };
