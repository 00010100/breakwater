import { parseArgs } from "node:util";
import { readConfig } from "../config";
import { signInitData } from "../telegram";

// Ссылка, которая открывает игру так, как её открыл бы Telegram: с подписанными
// данными игрока. Нужна, чтобы проверить вход без бота.

try {
  process.loadEnvFile(".env");
} catch {
  // Файла нет.
}
const { botToken } = readConfig();
if (!botToken) {
  console.error("Нет TELEGRAM_BOT_TOKEN. Для проверки впиши в .env любую строку и перезапусти сервер.");
  process.exit(1);
}
const { values } = parseArgs({
  options: { id: { type: "string", default: "1001" }, name: { type: "string", default: "Тестовий" }, start: { type: "string", default: "" } },
});
const data = new URLSearchParams({
  auth_date: String(Math.floor(Date.now() / 1000)),
  query_id: "local",
  user: JSON.stringify({ id: Number(values.id), first_name: values.name }),
});
if (values.start) data.set("start_param", values.start);
data.set("hash", signInitData(data, botToken));
const hash = new URLSearchParams({ tgWebAppData: data.toString(), tgWebAppVersion: "9.0", tgWebAppPlatform: "web" });
console.log(`http://localhost:5173/#${hash}`);
