import { describe, expect, it } from "vitest";
import { checkInitData, signInitData } from "../telegram";

const TOKEN = "123456:TEST-throwaway-token";
const NOW = Date.UTC(2027, 0, 1);
const seconds = NOW / 1000;

/** Данные, какие присылает Telegram. */
function launch(change: Record<string, string> = {}, token = TOKEN): string {
  const fields = new URLSearchParams({
    query_id: "AAE",
    user: JSON.stringify({ id: 1001, first_name: "Оля & Ко", language_code: "uk" }),
    auth_date: String(seconds - 30),
    signature: "third-party-signature",
    ...change,
  });
  fields.set("hash", signInitData(fields, token));
  return fields.toString();
}

describe("вход через Telegram", () => {
  it("настоящая подпись проходит, имя читается", () => {
    expect(checkInitData(launch(), TOKEN, NOW)).toEqual({ id: 1001, name: "Оля & Ко" });
  });

  it("чужой токен, правка любого поля и пустой токен не проходят", () => {
    expect(checkInitData(launch({}, "999:other"), TOKEN, NOW)).toBeNull();
    expect(checkInitData(launch(), "", NOW)).toBeNull();
    for (const [name, value] of [["user", '{"id":1}'], ["auth_date", String(seconds)], ["query_id", "x"], ["signature", "x"]]) {
      const forged = new URLSearchParams(launch());
      forged.set(name, value);
      expect(checkInitData(forged.toString(), TOKEN, NOW), name).toBeNull();
    }
    const added = new URLSearchParams(launch());
    added.set("start_param", "admin");
    expect(checkInitData(added.toString(), TOKEN, NOW)).toBeNull();
  });

  it("подпись старше суток и подпись из будущего не проходят", () => {
    expect(checkInitData(launch({ auth_date: String(seconds - 23 * 3600) }), TOKEN, NOW)).not.toBeNull();
    expect(checkInitData(launch({ auth_date: String(seconds - 25 * 3600) }), TOKEN, NOW)).toBeNull();
    expect(checkInitData(launch({ auth_date: String(seconds + 3600) }), TOKEN, NOW)).toBeNull();
    expect(checkInitData(launch({ auth_date: "soon" }), TOKEN, NOW)).toBeNull();
  });

  it("без игрока, с битым игроком, с повтором поля и мусором не проходит", () => {
    for (const user of ["", "null", "{", '{"id":"1001"}', '{"id":-5}', '{"id":1.5}', "[]"]) {
      expect(checkInitData(launch({ user }), TOKEN, NOW), user).toBeNull();
    }
    expect(checkInitData(`${launch()}&user=${encodeURIComponent('{"id":7}')}`, TOKEN, NOW)).toBeNull();
    for (const text of ["", "hash=", "hash=zz", `hash=${"0".repeat(64)}`, "%%%"]) expect(checkInitData(text, TOKEN, NOW), text).toBeNull();
  });
});
