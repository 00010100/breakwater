import type { FastifyInstance } from "fastify";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import { CARS } from "../src/game/content/cars";
import { PAINTS } from "../src/game/content/paints";
import { levelOf, LEVELS } from "../src/game/content/rivals";
import { TRACKS } from "../src/game/content/tracks";
import { isFront, MODULE_IDS } from "../src/game/content/weapons";
import { loadPhysics } from "../src/game/sim/sim";
import type { DuoCar, DuoRefusal, FromPlayer, FromServer } from "../src/online/duo";
import { SIM_VERSION } from "../src/online/rules";
import { accountOf } from "./accounts";
import type { Db } from "./db";
import { kitOf } from "./jobs";
import { Limiter } from "./limiter";
import { type Line, type Room, Rooms } from "./rooms";

/** Больше этого игра не присылает: длиннее только чужие письма. */
const MAX_MESSAGE = 2048;
/** Столько ждём первое письмо с ключом, мс. */
const HELLO_MS = 8000;
/** Молчащее соединение считаем оборванным, мс. */
const PULSE_MS = 5000;
/** Игра шлёт 60 нажатий в секунду, после провала связи приходят все накопленные. Больше — уже не игра. */
const MESSAGES_PER_SECOND = 600;
/** Не успеваем отдать столько байт — снимки пропускаем, новый всё равно важнее. */
const BACKLOG = 64 * 1024;

const has = (list: readonly { id: string }[], id: unknown): id is string => list.some((x) => x.id === id);

function parseCar(raw: unknown): DuoCar | null {
  const { car, paint, front, trap } = (raw ?? {}) as Record<string, string>;
  const module = (id: string, forward: boolean) => MODULE_IDS.some((m) => m === id && isFront(m) === forward);
  return has(CARS, car) && has(PAINTS, paint) && module(front, true) && module(trap, false)
    ? ({ car, paint, front, trap } as DuoCar)
    : null;
}

/** Письмо игры. null — не наше. */
function parse(text: string): FromPlayer | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const word = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
  switch (raw.t) {
    case "hello": {
      const { token, sim, room, key, track, level } = raw;
      const car = parseCar(raw.car);
      if (!word(token, 100) || typeof sim !== "number" || !car || !has(TRACKS, track)) return null;
      // Игра прежней версии сложности не знает: ей ответит проверка sim, а не «запрос не понят».
      if (level !== undefined && !has(LEVELS, level)) return null;
      if ((room !== null && !word(room, 12)) || (key !== null && !word(key, 40))) return null;
      return { t: "hello", token, sim, room, key, track, level: levelOf(level).id, car };
    }
    case "ready": {
      const car = parseCar(raw.car);
      return car && typeof raw.ready === "boolean" ? { t: "ready", ready: raw.ready, car } : null;
    }
    case "loaded":
      return typeof raw.n === "number" ? { t: "loaded", n: raw.n } : null;
    case "ping":
      return typeof raw.at === "number" ? { t: "ping", at: raw.at } : null;
    case "leave":
      return { t: "leave" };
    default:
      return null;
  }
}

const bytesOf = (data: RawData): Uint8Array =>
  Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data;

/** Живые гонки: сокет /ws рядом с обычными запросами. */
export function openSockets(app: FastifyInstance, db: Db): Rooms {
  const rooms = new Rooms();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  const hellos = new Limiter(60);

  app.server.on("upgrade", (request, socket, head) => {
    if (new URL(request.url ?? "/", "http://local").pathname !== "/ws") return socket.destroy();
    wss.handleUpgrade(request, socket, head, (ws) => serve(ws));
  });
  app.addHook("onClose", async () => {
    rooms.close();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });

  const serve = (ws: WebSocket): void => {
    let room: Room | null = null;
    let seat = -1;
    let greeted = false;
    let alive = true;
    let budget = MESSAGES_PER_SECOND;
    const now = () => performance.now();

    const line: Line = {
      say: (message: FromServer) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      },
      shot: (bytes) => {
        if (ws.readyState === ws.OPEN && ws.bufferedAmount < BACKLOG) ws.send(bytes);
      },
      hangUp: () => ws.close(1000),
    };
    const refuse = (reason: DuoRefusal): void => {
      line.say({ t: "no", reason });
      ws.close(1000);
    };

    const hello = async (m: Extract<FromPlayer, { t: "hello" }>): Promise<void> => {
      if (m.sim !== SIM_VERSION) return refuse("old-rules");
      const account = await accountOf(db, m.token);
      if (!account) return refuse("unauthorized");
      if (!hellos.allow(account.id)) return refuse("busy");
      let found = m.room === null ? null : rooms.find(m.room.toUpperCase());
      if (m.room !== null && !found) return refuse("not-found");
      if (!found) {
        await loadPhysics();
        found = rooms.open(m.track, m.level, await kitOf(m.track));
        if (!found) return refuse("busy");
      }
      // Пока искали профиль, окно могли закрыть.
      if (ws.readyState !== ws.OPEN) return;
      const at = found.enter({ account: account.id, name: account.name, car: m.car }, m.key, line, now());
      if (typeof at === "string") return refuse(at);
      room = found;
      seat = at;
    };

    const patience = setTimeout(() => room ?? refuse("bad-request"), HELLO_MS);
    const pulse = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, PULSE_MS);
    const refill = setInterval(() => (budget = MESSAGES_PER_SECOND), 1000);

    ws.on("pong", () => (alive = true));
    ws.on("message", (data, binary) => {
      alive = true;
      if (--budget < 0) return ws.terminate();
      if (binary) return room?.press(seat, bytesOf(data));
      const m = parse(bytesOf(data).toString());
      if (!m) return refuse("bad-request");
      if (m.t === "ping") return line.say({ t: "pong", at: m.at });
      if (m.t === "hello") {
        if (greeted) return refuse("bad-request");
        greeted = true;
        return void hello(m).catch((error) => {
          console.error(error);
          refuse("busy");
        });
      }
      if (!room) return;
      if (m.t === "ready") room.ready(seat, m.ready, m.car, now());
      if (m.t === "loaded") room.loaded(seat, m.n, now());
      if (m.t === "leave") {
        room.leave(seat, now());
        room = null;
        ws.close(1000);
      }
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(patience);
      clearInterval(pulse);
      clearInterval(refill);
      room?.lose(seat, line, now());
      room = null;
    });
  };

  return rooms;
}
