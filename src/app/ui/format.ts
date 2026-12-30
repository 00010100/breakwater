/** «1:54,43» */
export const formatTime = (seconds: number): string => {
  const hundredths = Math.floor(seconds * 100 + 1e-6);
  const m = Math.floor(hundredths / 6000);
  const s = Math.floor((hundredths % 6000) / 100);
  const h = hundredths % 100;
  return `${m}:${String(s).padStart(2, "0")},${String(h).padStart(2, "0")}`;
};

/** Отрыв со знаком и сотыми: «+4,20», а от минуты «+1:54,43». */
export const formatGap = (seconds: number): string => {
  const size = Math.round(Math.abs(seconds) * 100) / 100;
  return `${seconds < 0 ? "−" : "+"}${size < 60 ? size.toFixed(2).replace(".", ",") : formatTime(size)}`;
};

export const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;
