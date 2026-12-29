import type { TelegramLaunch } from "../online/account";

const KEY = "breakwater.telegram";

/**
 * Telegram кладёт данные запуска в адрес после решётки. null — игра открыта в
 * обычном браузере. Копия на время вкладки нужна для перезагрузки страницы.
 */
export function telegramLaunch(hash = location.hash): TelegramLaunch | null {
  let initData = new URLSearchParams(hash.replace(/^#/, "")).get("tgWebAppData") ?? "";
  try {
    if (initData) sessionStorage.setItem(KEY, initData);
    else initData = sessionStorage.getItem(KEY) ?? "";
  } catch {
    // Хранилище закрыто: после перезагрузки игра откроется гостем.
  }
  if (!initData) return null;
  return { initData, start: new URLSearchParams(initData).get("start_param") ?? "" };
}
