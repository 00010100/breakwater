import { button, el } from "./dom";

/** Скопировать текст. По обычному http буфер обмена закрыт, тогда копирует само поле. */
async function copy(field: HTMLInputElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(field.value);
    return true;
  } catch {
    field.focus();
    field.select();
    return document.execCommand?.("copy") ?? false;
  }
}

/** Ссылка в поле и кнопка «Скопіювати». */
export class LinkRow {
  readonly root: HTMLElement;
  private readonly field: HTMLInputElement;

  constructor(parent: HTMLElement, onCopy: (done: boolean) => void) {
    this.root = el("div", "field share", parent);
    this.field = el("input", "", this.root);
    this.field.readOnly = true;
    this.field.setAttribute("aria-label", "Посилання для друга");
    this.field.addEventListener("focus", () => this.field.select());
    button("second small", this.root, "Скопіювати", () => void copy(this.field).then(onCopy));
  }

  /** null — ссылки ещё нет. */
  set(link: string | null): void {
    this.root.classList.toggle("off", link === null);
    if (link !== null && this.field.value !== link) this.field.value = link;
  }
}
