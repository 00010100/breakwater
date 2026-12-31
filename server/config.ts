import { readSwitches, type Switches } from "./features";

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  /** Пустая строка — входа через Telegram нет. */
  botToken: string;
  /** Папка собранной игры. Пустая строка — страницу отдаёт кто-то другой, на своём компьютере это vite. */
  webDir: string;
  /** Адреса прокси через запятую: только от них сервер принимает адрес игрока в X-Forwarded-For. */
  trustProxy: string;
  /** Вход через Telegram в браузере: номер и ключ из BotFather, раздел Login Widget. Пусто — входа нет. */
  loginId: string;
  loginSecret: string;
  /** Адрес игры снаружи, если сервер не узнаёт его из запроса. */
  publicUrl: string;
  /** Какие возможности кому видны: features.ts. */
  switches: Switches;
  /** Без свежей проверенной копии схему базы не менять. На своём компьютере выключено. */
  requireBackup: boolean;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT=${env.PORT} не похож на номер порта`);
  return {
    databaseUrl: env.DATABASE_URL || "postgres://breakwater:breakwater@localhost:5434/breakwater",
    host: env.HOST || "127.0.0.1",
    port,
    botToken: (env.TELEGRAM_BOT_TOKEN ?? "").trim(),
    webDir: env.WEB_DIR ?? "",
    trustProxy: env.TRUST_PROXY ?? "",
    loginId: (env.TELEGRAM_LOGIN_ID ?? "").trim(),
    loginSecret: (env.TELEGRAM_LOGIN_SECRET ?? "").trim(),
    publicUrl: (env.PUBLIC_URL ?? "").trim(),
    switches: readSwitches(env.FEATURES ?? ""),
    requireBackup: env.REQUIRE_BACKUP === "1",
  };
}
