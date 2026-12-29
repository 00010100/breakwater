export const formatTime = (seconds: number): string => {
  const hundredths = Math.floor(seconds * 100 + 1e-6);
  const m = Math.floor(hundredths / 6000);
  const s = Math.floor((hundredths % 6000) / 100);
  const h = hundredths % 100;
  return `${m}:${String(s).padStart(2, "0")}.${String(h).padStart(2, "0")}`;
};

/** Отрыв со знаком и двумя знаками после запятой: на финише решают сотые. */
export const formatGap = (seconds: number): string =>
  `${seconds < 0 ? "−" : "+"}${Math.abs(seconds).toFixed(2)}`;

export const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;
