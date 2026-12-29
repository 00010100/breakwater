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

export interface TeamDef {
  id: string;
  name: string;
  color: number;
}

export interface RivalDef extends TeamDef {
  skill: BotSkill;
}

export const PLAYER: TeamDef = { id: "player", name: "Ти", color: 0xf2c230 };

/** Соперники от сильного к слабому. */
export const RIVALS: readonly RivalDef[] = [
  {
    id: "krab",
    name: "Краб",
    color: 0xd8432e,
    skill: { pace: 0.68, line: 0.6, reaction: 0.15, mistakes: 0.5, longWay: 0.1 },
  },
  {
    id: "yakir",
    name: "Якір",
    color: 0x3b7ddd,
    skill: { pace: 0.62, line: 0.45, reaction: 0.22, mistakes: 0.8, longWay: 0.35 },
  },
  {
    id: "baklan",
    name: "Баклан",
    color: 0xe9ecef,
    skill: { pace: 0.56, line: 0.35, reaction: 0.3, mistakes: 1.2, longWay: 0.2 },
  },
];

/** Кто ведёт машину игрока после финиша. */
export const AUTOPILOT: BotSkill = { pace: 0.75, line: 0.8, reaction: 0.2, mistakes: 0, longWay: 0 };
