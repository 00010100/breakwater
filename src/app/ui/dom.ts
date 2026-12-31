export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent: HTMLElement,
  text = "",
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  parent.appendChild(node);
  return node;
};

/** Кнопка меню. После нажатия теряет фокус: иначе пробел и Enter нажмут её снова. */
export const button = (className: string, parent: HTMLElement, text: string, onClick: () => void): HTMLButtonElement => {
  const node = el("button", className, parent, text);
  node.type = "button";
  node.addEventListener("click", () => {
    onClick();
    node.blur();
  });
  return node;
};

export const icon = (svg: string, parent: HTMLElement, className = ""): HTMLElement => {
  const node = el("i", `icon ${className}`.trim(), parent);
  node.innerHTML = svg;
  return node;
};

export const setText = (node: HTMLElement, text: string): void => {
  if (node.textContent !== text) node.textContent = text;
};

/** Подробности по нажатию. Пока они открыты, на root стоит detailed: на телефоне им уступает таблица. */
export function details(parent: HTMLElement, root: HTMLElement, title: string): { root: HTMLDetailsElement; list: HTMLElement } {
  const node = el("details", "more", parent);
  el("summary", "", node, title);
  node.addEventListener("toggle", () => root.classList.toggle("detailed", node.open));
  return { root: node, list: el("div", "list", node) };
}

/** Выбор одного из нескольких вариантов в ряд. */
export class Choice<T extends string> {
  readonly root: HTMLElement;
  private readonly nodes: [T, HTMLButtonElement][];

  constructor(parent: HTMLElement, label: string, options: readonly { id: T; name: string }[], pick: (id: T) => void) {
    this.root = el("div", "choices", parent);
    this.root.setAttribute("role", "group");
    this.root.setAttribute("aria-label", label);
    this.nodes = options.map(({ id, name }) => [id, button("choice-item", this.root, name, () => pick(id))]);
  }

  /** locked — выбранное видно, но менять его уже поздно. */
  sync(chosen: T, locked = false): void {
    this.root.classList.toggle("locked", locked);
    for (const [id, node] of this.nodes) {
      node.classList.toggle("on", id === chosen);
      node.setAttribute("aria-pressed", String(id === chosen));
      node.disabled = locked;
    }
  }
}

/** Три косые полоски, как на заводской табличке. */
export const bars = (parent: HTMLElement): HTMLElement => {
  const node = el("i", "bars", parent);
  for (let i = 0; i < 3; i++) el("i", "", node);
  return node;
};

/** Сколько секунд кнопка ждёт второго нажатия. */
const SURE_SECONDS = 4;

/**
 * Действие, которое не отменить, срабатывает со второго нажатия: первое могло
 * быть случайным. label — где показать вопрос.
 */
export function sure(label: () => HTMLElement, text: string, ask: string, done: () => void): () => void {
  let timer = 0;
  const calm = () => {
    window.clearTimeout(timer);
    timer = 0;
    setText(label(), text);
  };
  return () => {
    if (timer !== 0) {
      calm();
      done();
      return;
    }
    setText(label(), ask);
    timer = window.setTimeout(calm, SURE_SECONDS * 1000);
  };
}
