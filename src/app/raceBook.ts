import { type CarId, carOf } from "../game/content/cars";
import { REWARDS } from "../game/content/economy";
import { DEFAULT_LEVEL, type LevelId, PLAYER } from "../game/content/rivals";
import type { TrackId } from "../game/content/tracks";
import { CUP_POINTS, type CupRecord } from "../game/cup";
import type { Match } from "../game/match";
import type { Offer, Profile } from "./profile";
import { MODULE_NAME, PART_NAME, roman } from "./ui/words";

/** Строка зачёта после этапа. */
export interface StandingRow {
  id: string;
  points: number;
  /** Очки за этот этап. */
  gained: number;
  /** Место в кубке до этого этапа. 0 — это первый этап. */
  was: number;
}

/** Что изменил в кубке этот этап. */
export interface CupOutcome {
  /** Номер этапа с 1 и сколько их всего. */
  stage: number;
  stages: number;
  /** Место и очки игрока на этапе. */
  place: number;
  gained: number;
  /** Место и очки игрока в кубке. */
  total: { place: number; points: number };
  rows: readonly StandingRow[];
  /** Все этапы пройдены: вот итог. */
  record: CupRecord | null;
}

/** Что рассказать после финиша кроме таблицы гонки. */
export interface Outcome {
  /** null — наград за этот заезд нет. */
  reward: number | null;
  /** Почему наград нет. */
  why: string;
  credits: number;
  /** Что открылось: «Відкрито: Міна». */
  news: string;
  /** На что уже хватает денег. */
  offer: string;
  cup: CupOutcome | null;
  /** Надпись на главной кнопке. */
  onward: string;
  /** Заезд закончен раньше финиша: последнее место, но ни времени, ни рекорда, ни награды. */
  retired: boolean;
}

const offerText = (profile: Profile, offer: Offer | null): string => {
  if (!offer) return "";
  if (offer.kind === "car") return `вистачає на «${carOf(offer.car).name}»`;
  if (offer.kind === "part") return `вистачає на ${PART_NAME[offer.part].toLowerCase()} ${roman(profile.levels()[offer.part] + 1)}`;
  const own = profile.module(offer.module);
  return `вистачає на ${MODULE_NAME[offer.module].toLowerCase()}${own ? ` ${roman(own.level + 1)}` : ""}`;
};

/** Условия заезда, которые важны для записи. */
export interface Entry {
  mode: "single" | "cup";
  track: TrackId;
  level: LevelId;
  car: CarId;
  /** Номер кубка: у сервера он из билета. */
  cup: string;
  /** Награды не будет: сервер не выдал билет. */
  unpaid?: boolean;
}

/** Номер кубка, который ведёт сам браузер. */
export const localCup = (now = Date.now(), random = Math.random()): string => `local-${now.toString(36)}-${Math.floor(random * 36 ** 6).toString(36)}`;

/**
 * Записывает итог заезда в профиль, один раз. Обычную гонку — на финише игрока,
 * а этап кубка — когда известны места всех четверых.
 */
export class RaceBook {
  outcome: Outcome | null = null;
  /** null — заезд уже закрыт: пока грузится следующая трасса, прошлый финиш не считается снова. */
  private profile: Profile | null = null;
  private entry: Entry = { mode: "single", track: "", level: DEFAULT_LEVEL, car: "", cup: "" };
  /** Номер этапа кубка, с 0. null — обычный заезд. */
  private round: number | null = null;

  /** Начался новый заезд. */
  open(profile: Profile, entry: Entry): void {
    this.leave();
    this.entry = entry;
    this.profile = profile;
    this.round = entry.mode === "cup" ? profile.cupRace : null;
  }

  /** Этап кубка: его результат окончательный, переиграть после записи нельзя. */
  get final(): boolean {
    return this.round !== null && this.outcome !== null && this.outcome.cup !== null;
  }

  /** Игрок финишировал в кубке, а места остальных ещё считаются. */
  counting({ player }: Match): boolean {
    return this.profile !== null && this.round !== null && this.outcome === null && player.race.finish !== null;
  }

  /** Вызывать после каждого кадра заезда. */
  watch(match: Match): void {
    const { profile, round, entry } = this;
    const { player, sim } = match;
    if (player.race.finish === null || !profile || this.outcome) return;
    if (round !== null && !match.settled) return;
    const place = sim.placeOf(player);
    profile.together(() => {
      const before = round === null ? null : this.standings(profile);
      const { reward, mine } = entry.unpaid ? { reward: 0, mine: false } : profile.finishRace(place, entry.track, player.race.best);
      const cup = round === null || !before ? null : this.stage(profile, round, match, before);
      this.outcome = {
        reward: profile.free || entry.unpaid ? null : reward,
        why: entry.unpaid ? "Сервер не відповідав" : "Вільний вибір",
        credits: profile.data.credits,
        news: mine ? `Відкрито: ${MODULE_NAME.mine}` : "",
        offer: offerText(profile, profile.offer),
        cup,
        onward: round === null ? "Реванш" : this.next(profile, round),
        retired: false,
      };
    });
  }

  /**
   * Соперники доехали, и игрок закончил заезд, не доезжая. Денег и рекорда нет.
   * В кубке это последнее место и DNF, а в серии, начатой до версии 0.4, гонку
   * можно проехать заново. true — этап записан, серверу нужна запись гонки.
   */
  retire(match: Match): boolean {
    const { profile, round } = this;
    if (!profile || this.outcome || !match.last) return false;
    const counts = round !== null && profile.retireCounts;
    const before = this.standings(profile);
    this.outcome = {
      reward: null,
      why: "Гонку не закінчено",
      credits: profile.data.credits,
      news: "",
      offer: offerText(profile, profile.offer),
      cup: counts ? this.stage(profile, round, match, before) : null,
      onward: round === null ? "Реванш" : counts ? this.next(profile, round) : "Ще раз",
      retired: true,
    };
    return counts;
  }

  private next({ cupTracks }: Profile, round: number): string {
    return round === cupTracks.length - 1 ? "Підсумки кубка" : "Наступний етап";
  }

  /** Места команд в кубке сейчас, с 1. */
  private standings(profile: Profile): Map<string, number> {
    return new Map(profile.cupRace === 0 ? [] : profile.cupRows.map((r, i) => [r.id, i + 1]));
  }

  private stage(profile: Profile, round: number, match: Match, before: ReadonlyMap<string, number>): CupOutcome | null {
    const { entry } = this;
    const { order, times } = match.result;
    if (!profile.recordStage(round, { order, times, car: entry.car }, entry.cup, entry.level)) return null;
    const record = profile.cupOf(entry.cup) ?? null;
    const rows = record ? record.order.map((id, i) => ({ id, points: record.points[i] })) : profile.cupRows;
    const gain = (id: string) => CUP_POINTS[order.indexOf(id)];
    const mine = rows.findIndex((r) => r.id === PLAYER.id);
    return {
      stage: round + 1,
      stages: profile.cupTracks.length,
      place: order.indexOf(PLAYER.id) + 1,
      gained: gain(PLAYER.id),
      total: { place: mine + 1, points: rows[mine].points },
      rows: rows.map(({ id, points }) => ({ id, points, gained: gain(id), was: before.get(id) ?? 0 })),
      record,
    };
  }

  /** Чем обернётся досрочное завершение: говорим до того, как игрок решит. */
  get stakes(): string {
    const { profile, round, entry } = this;
    if (!profile) return "";
    const cup = round === null ? "" : profile.retireCounts ? ` У кубок піде 4 місце: +${CUP_POINTS[3]} очко.` : " Гонка кубка не зарахується, її можна проїхати ще раз.";
    if (profile.free) return `Вільний вибір: нагород немає в будь-якому разі.${cup}`;
    const pay = entry.unpaid ? "" : ` Доїдеш: 4 місце і +${REWARDS[3]} кредитів.`;
    return `Завершиш зараз: 4 місце, DNF, без кредитів і рекорду.${cup}${pay}`;
  }

  /** Игрок ушёл с итогов. */
  leave(): void {
    this.profile = null;
    this.outcome = null;
    this.round = null;
  }
}
