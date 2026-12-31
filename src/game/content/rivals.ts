import type { CarId } from "./cars";
import { type DriftSpot, type DriftStyle, spotsFor } from "./driftSpots";
import type { TrackId } from "./tracks";
import type { FrontId, TrapId } from "./weapons";

/** Насколько хорошо едет бот. Стартовые гипотезы для тестов. */
export interface BotSkill {
  /** Доля предела сцепления, с которой бот проходит повороты. */
  pace: number;
  /** Насколько точно держит гоночную линию: 0 — едет по центру, 1 — идеально. */
  line: number;
  /** Через сколько секунд бот замечает новое: машину, ловушку, цель. Рулит он непрерывно. */
  reaction: number;
  /** Сколько ошибок в среднем за 30 секунд, это примерно круг. */
  mistakes: number;
  /** Как часто выбирает длинную ветку развилки, 0–1. */
  longWay: number;
  /** Где бот дрифтует, если дрифт включён. Без него — нигде. */
  drift?: readonly DriftSpot[];
}

/**
 * Как бот думает. line — базовая линия: едет коротким путём и бьёт, как только может.
 * charge — с пустой батареей заезжает за зарядом и бережёт выстрел до выхода из поворота.
 * full — смотрит на место в гонке, угрозы и запас энергии.
 */
export type Plan = "line" | "charge" | "full";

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
  /** Сколько секунд терпит преследователя, прежде чем сбросить ловушку. Она бьёт сразу, поэтому не спешит. */
  tail: number;
  /** При стольких зарядах и меньше сворачивает на полосу подзарядки. -1 — никогда. */
  recharge: number;
  /** Шанс вовремя заметить ловушку на дороге, 0–1. */
  notice: number;
  /** За сколько метров он её замечает. */
  sight?: number;
  /** А ловушку, которую видел на прошлых кругах, помнит и объезжает заранее: за столько метров. */
  recall?: number;
  /** Как часто закрывается миной от летящей ракеты, 0–1. Реакция при этом обычная. */
  defend?: number;
  /** Какую долю подходящих моментов использует, 0–1. Без неё — все. */
  attack?: number;
  /** Как часто стреляет по ящику на линии огня, 0–1. Что внутри, он не знает. */
  loot?: number;
  plan?: Plan;
}

/** Сложность ботов. Скорость, урон и заряды у всех уровней одинаковые. */
export type LevelId = "easy" | "normal" | "hard";

export interface LevelDef {
  id: LevelId;
  name: string;
  /** На сколько круг медленнее чистого круга опытного игрока, доли: от и до. */
  slower: readonly [number, number];
  skill: Pick<BotSkill, "line" | "reaction" | "mistakes">;
  fight: Pick<BotFight, "attack" | "loot" | "notice" | "sight" | "recall" | "defend" | "plan">;
  /** Где дрифтует, если дрифт включён. Лёгкий его не умеет. */
  drift?: DriftStyle;
}

export const LEVELS: readonly LevelDef[] = [
  {
    id: "easy",
    name: "Легко",
    slower: [0.1, 0.15],
    skill: { line: 0.35, reaction: 0.5, mistakes: 1 },
    fight: { attack: 0.5, notice: 0.65, sight: 32, recall: 32, defend: 0, plan: "line" },
  },
  {
    id: "normal",
    name: "Середньо",
    slower: [0.04, 0.08],
    skill: { line: 0.6, reaction: 0.3, mistakes: 0.6 },
    fight: { attack: 0.75, loot: 0.35, notice: 0.8, sight: 32, recall: 48, defend: 0.4, plan: "charge" },
    drift: "plain",
  },
  {
    id: "hard",
    name: "Складно",
    slower: [0, 0.03],
    skill: { line: 0.9, reaction: 0.17, mistakes: 0.3 },
    fight: { attack: 0.9, loot: 0.6, notice: 0.92, sight: 48, recall: 70, defend: 0.85, plan: "full" },
    drift: "chosen",
  },
];
export const DEFAULT_LEVEL: LevelId = "normal";
export const levelOf = (id: unknown): LevelDef => LEVELS.find((l) => l.id === id) ?? LEVELS.find((l) => l.id === DEFAULT_LEVEL)!;

export interface TeamDef {
  id: string;
  name: string;
  color: number;
}

export interface RivalDef extends TeamDef {
  car: CarId;
  fight: Pick<BotFight, "front" | "trap" | "aim" | "straightOnly" | "reserve" | "tail">;
  /**
   * Запас в поворотах на каждой трассе: легко, середньо, складно. Подобран под темп
   * уровня командой npm run measure -- tempo: сама машина у бота обычная.
   */
  pace: Readonly<Record<TrackId, readonly [number, number, number]>>;
}

export const PLAYER: TeamDef = { id: "player", name: "Ти", color: 0xf5b70a };

/** Соперники от сильного к слабому. */
export const RIVALS: readonly RivalDef[] = [
  {
    id: "krab",
    name: "Краб",
    color: 0xd8432e,
    car: "skat",
    // Агрессор: бережёт ракету для прямой.
    fight: { front: "rocket", trap: "mine", aim: 0.5, straightOnly: true, reserve: 0, tail: 3 },
    pace: { "terminal-07": [0.67, 0.74, 0.81], "dry-dock": [0.62, 0.72, 0.78], quarry: [0.68, 0.76, 0.82], "neon-city": [0.69, 0.78, 0.87], "red-dunes": [0.61, 0.69, 0.78], "cloud-pass": [0.71, 0.8, 0.87] },
  },
  {
    id: "yakir",
    name: "Якір",
    color: 0x3b7ddd,
    car: "buksyr",
    // Защитник: держит заряд на масло и льёт его под преследователя.
    fight: { front: "rocket", trap: "oil", aim: 0.7, straightOnly: false, reserve: 1, tail: 2 },
    pace: { "terminal-07": [0.6, 0.7, 0.8], "dry-dock": [0.56, 0.7, 0.84], quarry: [0.67, 0.77, 0.85], "neon-city": [0.63, 0.74, 0.89], "red-dunes": [0.53, 0.62, 0.78], "cloud-pass": [0.66, 0.79, 0.93] },
  },
  {
    id: "baklan",
    name: "Баклан",
    color: 0x8fb82e,
    car: "shershen",
    // Технарь: дробовик для ближнего боя, мина тому, кто висит сзади.
    fight: { front: "shotgun", trap: "mine", aim: 0.55, straightOnly: false, reserve: 0, tail: 2 },
    pace: { "terminal-07": [0.68, 0.77, 0.87], "dry-dock": [0.58, 0.67, 0.78], quarry: [0.66, 0.74, 0.8], "neon-city": [0.69, 0.8, 0.92], "red-dunes": [0.59, 0.69, 0.81], "cloud-pass": [0.7, 0.79, 0.89] },
  },
];

/** Как соперник едет и воюет на этой трассе при этой сложности. */
export function botOf(rival: RivalDef, id: LevelId, track: TrackId): { skill: BotSkill; fight: BotFight } {
  const level = levelOf(id);
  const paces = rival.pace[track] ?? Object.values(rival.pace)[0];
  return {
    skill: {
      ...level.skill,
      pace: paces[LEVELS.indexOf(level)],
      longWay: 0,
      ...(level.drift && { drift: spotsFor(track, level.drift) }),
    },
    fight: { ...rival.fight, ...level.fight, recharge: { line: -1, charge: 0, full: 1 }[level.fight.plan!] },
  };
}

/** Ровный водитель без ошибок: за рулём в замерах и проверках. */
export const AUTOPILOT: BotSkill = { pace: 0.75, line: 0.8, reaction: 0.2, mistakes: 0, longWay: 0 };
