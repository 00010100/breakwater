import { toMs } from "../../online/laps";

/**
 * «1:54,43». Сначала целые миллисекунды, те же, что хранит сервер, и только
 * потом сотые: иначе экран заезда и история разошлись бы на сотую.
 */
export const formatTime = (seconds: number): string => {
  const hundredths = Math.floor(toMs(seconds) / 10);
  const m = Math.floor(hundredths / 6000);
  const s = Math.floor((hundredths % 6000) / 100);
  const h = hundredths % 100;
  return `${m}:${String(s).padStart(2, "0")},${String(h).padStart(2, "0")}`;
};

/** Время из целых миллисекунд: так его хранит сервер. */
export const formatMs = (ms: number): string => formatTime(ms / 1000);

/** Отрыв от лидера. Считается из того, что видно на экране, поэтому время и отрыв всегда сходятся. */
export const formatGapMs = (ms: number, leader: number): string => formatGap(Math.floor(ms / 10) / 100 - Math.floor(leader / 10) / 100);

/** Отрыв со знаком и сотыми: «+4,20», а от минуты «+1:54,43». */
export const formatGap = (seconds: number): string => {
  const size = Math.round(Math.abs(seconds) * 100) / 100;
  return `${seconds < 0 ? "−" : "+"}${size < 60 ? size.toFixed(2).replace(".", ",") : formatTime(size)}`;
};

export const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;

/** «1 очко», «4 очки», «12 очок». */
export function pointsText(n: number): string {
  const tail = n % 100;
  const last = tail > 10 && tail < 20 ? 0 : tail % 10;
  return `${n} ${last === 1 ? "очко" : last > 1 && last < 5 ? "очки" : "очок"}`;
}

/** «30.12, 22:14» по часам игрока. 0 — когда это было, неизвестно. */
export function dateText(ms: number): string {
  if (ms === 0) return "Дата невідома";
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getDate())}.${two(d.getMonth() + 1)}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}
