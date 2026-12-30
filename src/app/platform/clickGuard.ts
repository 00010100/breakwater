/**
 * Второй щелчок двойного нажатия. Первый закрывает панель, а второй приходится
 * уже в то, что лежало под ней: так «Готово» в камере переключало под собой
 * «Вільний вибір». После закрытия панели щелчки недолго не слушаем.
 */
export class ClickGuard {
  private until = 0;
  private readonly now: () => number;

  constructor(target: EventTarget, now: () => number = () => performance.now()) {
    this.now = now;
    target.addEventListener("click", this.stop, true);
  }

  /** Экран под пальцем сменился. */
  hold(ms = 350): void {
    this.until = this.now() + ms;
  }

  private stop = (e: Event): void => {
    if (this.now() >= this.until) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
}
