/** Где сейчас игрок. */
export type Place = "home" | "garage" | "race";

/** Отсчёт после паузы: успеть взяться за руль, секунды. */
export const RESUME_SECONDS = 2;

/**
 * Что происходит на экране: меню, гараж или заезд, пауза и поворот телефона.
 * Не знает про DOM: кнопки и клавиши только вызывают методы.
 */
export class Session {
  place: Place = "home";
  paused = false;
  /** Экран выше, чем шире: заезд так не показываем. */
  tall = false;
  /** Сколько осталось отсчёта после паузы. */
  resume = 0;

  /** Симуляция идёт. */
  get running(): boolean {
    return this.place === "race" && !this.paused && !this.tall && this.resume === 0;
  }

  /** Просьба повернуть телефон или расширить окно. */
  get turnScreen(): boolean {
    return this.place === "race" && this.tall;
  }

  go(place: Place): void {
    this.place = place;
    this.paused = false;
    this.resume = 0;
  }

  /** Поставить заезд на паузу: кнопка, Esc или игра ушла в фон. */
  pause(): void {
    if (this.place === "race") this.paused = true;
  }

  /** live — гонка уже идёт: машину нельзя отдавать без отсчёта. */
  unpause(live: boolean): void {
    if (!this.paused) return;
    this.paused = false;
    this.resume = live ? RESUME_SECONDS : 0;
  }

  setTall(tall: boolean, live: boolean): void {
    if (this.tall && !tall && this.place === "race" && live) this.resume = RESUME_SECONDS;
    this.tall = tall;
  }

  tick(seconds: number): void {
    if (this.place === "race" && !this.paused && !this.tall) this.resume = Math.max(0, this.resume - seconds);
  }
}
