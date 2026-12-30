import { carOf } from "../game/content/cars";
import { REWARDS } from "../game/content/economy";
import { DEFAULT_LEVEL, type LevelId, PLAYER } from "../game/content/rivals";
import { type TrackId, trackInfo } from "../game/content/tracks";
import { CUP_TRACKS, type CupRow } from "../game/cup";
import type { Match } from "../game/match";
import type { Offer, Profile } from "./profile";
import { MODULE_NAME, PART_NAME, roman } from "./ui/words";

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
  cup: { rows: readonly CupRow[]; race: number; races: number; verdict: string } | null;
  /** Надпись на главной кнопке. */
  onward: string;
  /** Заезд закончен раньше финиша: последнее место, но ни времени, ни рекорда, ни награды. */
  retired: boolean;
}

export const CUP_WON = "Кубок твій!";

const offerText = (profile: Profile, offer: Offer | null): string => {
  if (!offer) return "";
  if (offer.kind === "car") return `вистачає на «${carOf(offer.car).name}»`;
  if (offer.kind === "part") return `вистачає на ${PART_NAME[offer.part].toLowerCase()} ${roman(profile.levels()[offer.part] + 1)}`;
  const own = profile.module(offer.module);
  return `вистачає на ${MODULE_NAME[offer.module].toLowerCase()}${own ? ` ${roman(own.level + 1)}` : ""}`;
};

/**
 * Записывает итог заезда в профиль: награду один раз на финише игрока, а
 * таблицу кубка — пока соперники доезжают и порядок ещё меняется.
 */
export class RaceBook {
  outcome: Outcome | null = null;
  /** null — заезд уже закрыт: пока грузится следующая трасса, прошлый финиш не считается снова. */
  private profile: Profile | null = null;
  private track: TrackId = "";
  /** Номер гонки кубка. null — обычный заезд. */
  private round: number | null = null;
  private level: LevelId = DEFAULT_LEVEL;
  private order = "";
  /** Награды не будет: сервер не выдал билет. */
  private unpaid = false;

  /** Начался новый заезд. unpaid — в профиль он не пойдёт. */
  open(profile: Profile, mode: "single" | "cup", track: TrackId, level: LevelId, unpaid = false): void {
    this.leave();
    this.level = level;
    this.unpaid = unpaid;
    this.profile = profile;
    this.track = track;
    this.round = mode === "cup" ? profile.cupRace : null;
  }

  /** Гонка кубка: её результат окончательный, переиграть после финиша нельзя. */
  get final(): boolean {
    return this.outcome !== null && !this.outcome.retired && this.round !== null;
  }

  /** Вызывать после каждого кадра заезда. */
  watch({ sim, player }: Match): void {
    const { profile, round } = this;
    if (player.race.finish === null || !profile || this.outcome?.retired) return;
    if (!this.outcome) {
      const { reward, mine } = this.unpaid
        ? { reward: 0, mine: false }
        : profile.finishRace(sim.placeOf(player), this.track, player.race.best);
      this.outcome = {
        reward: profile.free || this.unpaid ? null : reward,
        why: this.unpaid ? "Сервер не відповідав" : "Вільний вибір",
        credits: profile.data.credits,
        news: mine ? `Відкрито: ${MODULE_NAME.mine}` : "",
        offer: offerText(profile, profile.offer),
        cup: null,
        onward: "Реванш",
        retired: false,
      };
    }
    if (round === null) return;
    const finished = sim.racers.every((r) => r.race.finish !== null);
    const ids = sim.order.map((r) => r.id);
    const order = `${ids.join()} ${finished}`;
    if (order === this.order) return;
    this.order = order;
    profile.recordCup(round, ids, this.level);
    const rows = profile.cupRows;
    const races = CUP_TRACKS.length;
    const last = round === races - 1;
    const place = rows.findIndex((r) => r.id === PLAYER.id) + 1;
    // Пока соперники едут, кубок ещё может перейти к другому.
    const verdict = !last || !finished ? "" : place === 1 ? CUP_WON : `Кубок: ${place} місце`;
    const first = verdict === CUP_WON && !profile.data.liveries.includes("port");
    this.outcome = {
      ...this.outcome,
      news: first ? "Нова ліврея: Портова" : this.outcome.news,
      cup: { rows, race: round + 1, races, verdict },
      onward: last ? "До меню" : `Далі: ${trackInfo(CUP_TRACKS[round + 1]).name}`,
    };
  }

  /**
   * Соперники доехали, и игрок закончил заезд, не доезжая. В профиль ничего не
   * идёт, как и у любой брошенной гонки: гонку кубка можно проехать заново.
   */
  retire(match: Match): void {
    const { profile } = this;
    if (!profile || this.outcome || !match.last) return;
    this.outcome = {
      reward: null,
      why: "Гонку не закінчено",
      credits: profile.data.credits,
      news: "",
      offer: offerText(profile, profile.offer),
      cup: null,
      onward: this.round === null ? "Реванш" : "Ще раз",
      retired: true,
    };
  }

  /** Чем обернётся досрочное завершение: говорим до того, как игрок решит. */
  get stakes(): string {
    const { profile, round } = this;
    if (!profile || profile.free) return "Вільний вибір: нагород немає в будь-якому разі.";
    const pay = this.unpaid ? "" : ` Доїдеш: 4 місце і +${REWARDS[3]} кредитів.`;
    const cup = round === null ? "" : " Гонка кубка не зарахується, її можна проїхати ще раз.";
    return `Завершиш зараз: 4 місце, DNF, без кредитів і рекорду.${pay}${cup}`;
  }

  /** Игрок ушёл с итогов: пройденный кубок закрывается, победа даёт ливрею. */
  leave(): void {
    if (this.final) this.profile?.settleCup();
    this.profile = null;
    this.outcome = null;
    this.round = null;
    this.order = "";
  }
}
