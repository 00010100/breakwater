const svg = (body: string): string =>
  `<svg viewBox="0 0 32 32" aria-hidden="true" fill="currentColor">${body}</svg>`;

/** Значки боя. Нарисованы здесь же, без внешних файлов. */
export const ICONS = {
  rocket: svg(
    '<path d="M27 5c-6-1-11 1-15 6l-5 1-3 5 5 0 6 6 0 5 5-3 1-5c5-4 7-9 6-15zM19 16a3 3 0 1 1 0-6 3 3 0 0 1 0 6zM8 21c-3 1-4 4-4 7 3 0 6-1 7-4z"/>',
  ),
  oil: svg(
    '<path d="M16 3c4 6 6 9 6 12a6 6 0 0 1-12 0c0-3 2-6 6-12z"/><path d="M6 21c-2 1-3 2-3 3 0 3 6 5 13 5s13-2 13-5c0-1-1-2-3-3-1 2-5 4-10 4s-9-2-10-4z"/>',
  ),
  mine: svg(
    '<path fill-rule="evenodd" d="M16 3a13 13 0 1 0 0 26 13 13 0 0 0 0-26zm0 3a10 10 0 1 1 0 20 10 10 0 0 1 0-20z"/><circle cx="16" cy="16" r="5"/>',
  ),
  shield: svg('<path d="M16 3l11 4v8c0 7-5 12-11 14C10 27 5 22 5 15V7z"/>'),
  bolt: svg('<path d="M19 2L6 18h8l-2 12 14-17h-8z"/>'),
};
