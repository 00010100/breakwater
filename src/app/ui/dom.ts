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

/** Три косые полоски, как на заводской табличке. */
export const bars = (parent: HTMLElement): HTMLElement => {
  const node = el("i", "bars", parent);
  for (let i = 0; i < 3; i++) el("i", "", node);
  return node;
};
