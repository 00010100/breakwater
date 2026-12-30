import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp, type Services } from "../app";
import { readConfig } from "../config";
import type { Db } from "../db";
import { inlineJudge } from "../judge";
import { freshDb, withDb } from "./base";

/** Собранная игра в миниатюре. Рядом лежит файл, который наружу попасть не должен. */
const home = mkdtempSync(join(tmpdir(), "breakwater-web-"));
const webDir = join(home, "dist");
mkdirSync(join(webDir, "assets"), { recursive: true });
writeFileSync(join(webDir, "index.html"), "<title>BREAKWATER</title>");
writeFileSync(join(webDir, "assets", "index-abc.js"), "export {};");
writeFileSync(join(home, "secret.txt"), "secret");
afterAll(() => rmSync(home, { recursive: true }));

describe("игра и сервер на одном адресе", () => {
  let app: FastifyInstance;
  beforeAll(() => {
    app = buildApp({ db: {} as Db, judge: inlineJudge, botToken: "", webDir });
  });
  afterAll(() => app.close());

  it("по ссылке друга открывается свежая страница, файлы сборки хранятся в браузере", async () => {
    for (const url of ["/", "/?r=ABC234", "/?c=ABCD2345"]) {
      const page = await app.inject(url);
      expect(page.body).toContain("BREAKWATER");
      expect(page.headers).toMatchObject({ "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
    }
    const script = await app.inject("/assets/index-abc.js");
    expect(script.headers["content-type"]).toContain("javascript");
    expect(script.headers["cache-control"]).toContain("immutable");
  });

  it("чужого не отдаёт, а неизвестный адрес отвечает как сервер", async () => {
    for (const url of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt", "/assets/old-build.js", "/api/nothing"]) {
      const reply = await app.inject(url);
      expect(reply.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(reply.body, url).not.toContain("secret");
      expect(reply.headers["cache-control"], url).toBe("no-store");
    }
    expect((await app.inject("/api/nothing")).json()).toEqual({ error: "not-found" });
  });

  it("без WEB_DIR сервер страницу не отдаёт: на своём компьютере это делает vite", async () => {
    const { webDir: dir, trustProxy, host } = readConfig({});
    expect({ dir, trustProxy, host }).toEqual({ dir: "", trustProxy: "", host: "127.0.0.1" });
    const bare = buildApp({ db: {} as Db, judge: inlineJudge, botToken: "", webDir: dir });
    expect((await bare.inject("/")).statusCode).toBe(404);
    await bare.close();
  });
});

withDb("адрес игрока за прокси", () => {
  let db: Db;
  beforeAll(async () => {
    db = await freshDb("web_tests");
    // Ограничение считает по минутам: часы стоят, чтобы минута не сменилась посреди проверки.
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterAll(async () => {
    vi.useRealTimers();
    await db?.end();
  });

  /** Столько гостей подряд успевают войти, пока сервер не попросит подождать. */
  const guests = async (extra: Partial<Services>, headers: (i: number) => Record<string, string>, remoteAddress: string) => {
    const app = buildApp({ db, judge: inlineJudge, botToken: "", ...extra });
    let n = 0;
    for (let i = 0; i < 70; i++) {
      const reply = await app.inject({ method: "POST", url: "/api/session/guest", headers: headers(i), remoteAddress });
      if (reply.statusCode === 200) n += 1;
    }
    await app.close();
    return n;
  };
  const everyoneElse = (i: number) => ({ "x-forwarded-for": `203.0.113.${i}` });

  it("ограничение входов считает игроков, а не прокси", async () => {
    expect(await guests({ trustProxy: "uniquelocal" }, everyoneElse, "172.17.0.1")).toBe(70);
    expect(await guests({}, everyoneElse, "172.17.0.1")).toBe(60);
    // Снаружи заголовок не помогает: ему верим только от своего прокси.
    expect(await guests({ trustProxy: "uniquelocal" }, everyoneElse, "198.51.100.7")).toBe(60);
  });
});
