import type { FastifyInstance } from "fastify";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import { Profile } from "../src/app/profile";
import { CARS } from "../src/game/content/cars";
import { type CupId, CUPS, cupWith, isCup } from "../src/game/content/cups";
import { PAINTS } from "../src/game/content/paints";
import { LEVELS } from "../src/game/content/rivals";
import { TRACKS } from "../src/game/content/tracks";
import type { SetupSpec } from "../src/game/content/upgrades";
import { isFront, MODULE_IDS } from "../src/game/content/weapons";
import type { Features } from "../src/online/features";
import type { Door, FromPlayer, FromServer, Look, RoomRefusal, RoomRules } from "../src/online/room";
import { PROTOCOL } from "../src/online/room";
import { SIM_VERSION } from "../src/online/rules";
import { accountOf, type Member } from "./accounts";
import type { Db } from "./db";
import { featuresFor, type Switches } from "./features";
import { loadSeries, seriesByCode } from "./history";
import { loadKits, readyKit } from "./jobs";
import { Limiter } from "./limiter";
import { readProfile } from "./profiles";
import { ratingOf } from "./ratings";
import { beginRace, keepSaving, saveRace } from "./results";
import { type Guest, type Line, type Room, Rooms } from "./rooms";

/** Больше этого игра не присылает: длиннее только чужие письма. */
const MAX_MESSAGE = 2048;
/** Столько ждём первое письмо с ключом, мс. */
const HELLO_MS = 8000;
/** Как часто меряем задержку. Ответа нет до следующей проверки — ещё одна, и соединение считаем оборванным, мс. */
const PULSE_MS = 2500;
/** Игра шлёт 30 пачек нажатий в секунду, после провала связи приходят все накопленные. Больше — уже не игра. */
const MESSAGES_PER_SECOND = 300;
/** Не успеваем отдать столько байт — снимки пропускаем, новый всё равно важнее. */
const BACKLOG = 64 * 1024;

type Raw = Record<string, unknown>;
const has = (list: readonly { id: string }[], id: unknown): id is string => list.some((x) => x.id === id);
const word = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const record = (v: unknown): Raw => (typeof v === "object" && v !== null ? (v as Raw) : {});

function parseLook(raw: unknown): Look | null {
  const { car, paint, front, trap, drift } = record(raw);
  const module = (id: unknown, forward: boolean) => MODULE_IDS.some((m) => m === id && isFront(m) === forward);
  return has(CARS, car) && has(PAINTS, paint) && module(front, true) && module(trap, false) ? ({ car, paint, front, trap, drift: drift === true } as Look) : null;
}

function parseRules(raw: unknown): RoomRules | null {
  const { track, cup, bots, level, own } = record(raw);
  if (!has(TRACKS, track) || !(cup === null || isCup(cup)) || !has(LEVELS, level) || typeof bots !== "boolean" || typeof own !== "boolean") return null;
  return { track, cup, bots, level, own } as RoomRules;
}

function parseDoor(raw: unknown): Door | null {
  const door = record(raw);
  switch (door.to) {
    case "new": {
      const rules = parseRules(door.rules);
      return rules && { to: "new", rules };
    }
    case "code":
      return word(door.code, 12) ? { to: "code", code: door.code.toUpperCase() } : null;
    case "quick":
      return { to: "quick" };
    case "series":
      return typeof door.id === "string" && /^[0-9a-f-]{36}$/.test(door.id) ? { to: "series", id: door.id } : null;
    default:
      return null;
  }
}

/** Письмо игры. null — не наше. */
export function parse(text: string): FromPlayer | null {
  let raw: Raw;
  try {
    raw = record(JSON.parse(text));
  } catch {
    return null;
  }
  switch (raw.t) {
    case "hello": {
      const { token, sim, proto, tab, takeover } = raw;
      if (!word(token, 100) || typeof sim !== "number") return null;
      // Игра прежней версии пишет иначе: ей ответит проверка версии, а не «запрос не понят».
      if (proto !== PROTOCOL) return { t: "hello", token, sim, proto: -1, tab: "", door: { to: "quick" }, look: {} as Look };
      const [door, look] = [parseDoor(raw.door), parseLook(raw.look)];
      return door && look && word(tab, 40) ? { t: "hello", token, sim, proto, tab, door, look, takeover: takeover === true } : null;
    }
    case "ready": {
      const look = parseLook(raw.look);
      return look && typeof raw.ready === "boolean" ? { t: "ready", ready: raw.ready, look } : null;
    }
    case "rules": {
      const rules = parseRules(raw.rules);
      return rules && { t: "rules", rules };
    }
    case "loaded":
      return typeof raw.n === "number" ? { t: "loaded", n: raw.n } : null;
    case "ping":
      return typeof raw.at === "number" ? { t: "ping", at: raw.at } : null;
    case "retire":
    case "later":
    case "bots":
    case "leave":
      return { t: raw.t };
    default:
      return null;
  }
}

const bytesOf = (data: RawData): Uint8Array =>
  Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data;

/** Можно ли этому игроку ехать здесь: вторые трассы включаются отдельно. */
const allowed = ({ track, cup }: { track: string; cup: CupId | null }, seen: Features): boolean =>
  cup ? cup !== "horizon" || seen.horizon : cupWith(track).id !== "horizon" || seen.height;

export interface SocketOptions {
  switches: Switches;
  /** Адрес игры снаружи. Пусто — верим имени из самого запроса. */
  publicUrl: string;
}

/** Живые гонки: сокет /ws рядом с обычными запросами. */
export function openSockets(app: FastifyInstance, db: Db, { switches, publicUrl }: SocketOptions): Rooms {
  const rooms = new Rooms({
    kit: readyKit,
    begin: (head) => void beginRace(db, head, readyKit(head.start.track)).catch((error: Error) => console.error("Начало гонки:", error.message)),
    save: (race) => keepSaving(() => saveRace(db, race, readyKit(race.start.track))),
  });
  // Высоту в быстрой игре включаем, только когда её видят все.
  rooms.quickTracks = CUPS.filter((c) => c.id !== "horizon" || switches.height === "on").flatMap((c) => c.tracks);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  const hellos = new Limiter(60);

  /** Страница другого сайта живую гонку не откроет. Без Origin приходят не браузеры, их проверит ключ. */
  const ours = (origin: string | undefined, host: string | undefined): boolean => {
    if (!origin) return true;
    try {
      return new URL(origin).host === (publicUrl ? new URL(publicUrl).host : host);
    } catch {
      return false;
    }
  };

  app.server.on("upgrade", (request, socket, head) => {
    if (new URL(request.url ?? "/", "http://local").pathname !== "/ws" || !ours(request.headers.origin, request.headers.host)) return socket.destroy();
    wss.handleUpgrade(request, socket, head, (ws) => serve(ws));
  });
  // Раньше самого сервера: он ждёт, пока закроются все соединения, а живой сокет сам не уйдёт.
  app.addHook("preClose", async () => {
    rooms.close();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });

  const garageOf = async (account: string): Promise<SetupSpec> => Profile.of((await readProfile(db, account)).data).spec;

  /** Комната, куда просится игрок. Строка — почему нельзя. */
  const open = async (door: Exclude<Door, { to: "quick" }>, account: Member, seen: Features): Promise<Room | RoomRefusal> => {
    if (door.to === "new") return allowed(door.rules, seen) ? (rooms.open(door.rules) ?? "busy") : "off";
    const live = door.to === "code" ? rooms.find(door.code) : rooms.withSeries(door.id);
    if (live) return live;
    // Комнаты уже нет, но в ней шёл кубок: он продолжится под тем же кодом.
    const id = door.to === "series" ? door.id : await seriesByCode(db, account.id, door.code);
    const saved = id && (await loadSeries(db, account.id, id));
    if (!id || !saved) return "not-found";
    // Пока искали, серию мог открыть кто-то другой из неё.
    return rooms.withSeries(id) ?? rooms.open(saved.rules, performance.now(), false, saved) ?? "busy";
  };

  const serve = (ws: WebSocket): void => {
    let room: Room | null = null;
    let seat = -1;
    let account: Member | null = null;
    let greeted = false;
    let waiting = false;
    /** Сколько проверок связи подряд без ответа. */
    let missed = 0;
    let pingedAt = 0;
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
      sit: (found, at) => {
        waiting = false;
        [room, seat] = [found, at];
      },
    };
    const refuse = (reason: RoomRefusal, code?: string): void => {
      line.say({ t: "no", reason, ...(code !== undefined && { code }) });
      ws.close(1000);
    };

    const hello = async (m: Extract<FromPlayer, { t: "hello" }>): Promise<void> => {
      if (m.sim !== SIM_VERSION || m.proto !== PROTOCOL) return refuse("old-rules");
      account = await accountOf(db, m.token);
      if (!account) return refuse("unauthorized");
      const { id, name, tester } = account;
      if (!hellos.allow(id)) return refuse("busy");
      const seen = featuresFor(switches, tester);
      if (!seen[m.door.to === "quick" ? "quick" : "rooms"]) return refuse("off");
      const guest: Guest = { account: id, name, tab: m.tab, look: m.look, garage: await garageOf(id) };
      await loadKits();
      if (m.door.to === "quick") {
        const rating = await ratingOf(db, id);
        if (ws.readyState !== ws.OPEN) return;
        const racing = rooms.racing(id);
        if (racing) return refuse("racing", racing.code);
        rooms.vacate(id, null, now());
        const no = rooms.wait(guest, rating, line, now());
        if (no) return refuse(no);
        waiting = true;
        return;
      }
      const found = await open(m.door, account, seen);
      if (typeof found === "string") return refuse(found);
      // Пока искали профиль, окно могли закрыть.
      if (ws.readyState !== ws.OPEN) return;
      if (!allowed(found.rules, seen)) return refuse("off");
      // Двух машин на трассах у одного профиля не бывает.
      const racing = rooms.racing(id);
      if (racing && racing !== found) return refuse("racing", racing.code);
      const at = found.enter(guest, line, now(), m.takeover);
      if (typeof at === "string") return refuse(at);
      rooms.vacate(id, found, now());
      rooms.queue.drop(id, now());
      [room, seat] = [found, at];
    };

    const patience = setTimeout(() => {
      if (!room && !waiting) refuse("bad-request");
    }, HELLO_MS);
    const pulse = setInterval(() => {
      if (missed >= 2) return ws.terminate();
      missed += 1;
      pingedAt = now();
      ws.ping();
    }, PULSE_MS);
    const refill = setInterval(() => (budget = MESSAGES_PER_SECOND), 1000);

    const act = async (m: Exclude<FromPlayer, { t: "hello" | "ping" }>): Promise<void> => {
      if (waiting) {
        if (m.t === "bots") rooms.queue.agree(line, now());
        if (m.t === "leave") {
          rooms.queue.leave(line, now());
          ws.close(1000);
        }
        return;
      }
      if (!room || !account) return;
      if (m.t === "ready") {
        const garage = await garageOf(account.id);
        room?.ready(seat, m.ready, m.look, garage, now());
      }
      if (m.t === "rules") {
        if (allowed(m.rules, featuresFor(switches, account.tester))) room.setRules(seat, m.rules, now());
      }
      if (m.t === "loaded") room.loaded(seat, m.n, now());
      if (m.t === "retire") room.retire(seat);
      if (m.t === "later") room.later(seat);
      if (m.t === "leave") {
        room.leave(seat, now());
        room = null;
        ws.close(1000);
      }
    };

    ws.on("pong", () => {
      missed = 0;
      room?.ping(seat, Math.round(now() - pingedAt));
    });
    ws.on("message", (data, binary) => {
      missed = 0;
      if (--budget < 0) return ws.terminate();
      if (binary) return room?.press(seat, bytesOf(data));
      const m = parse(bytesOf(data).toString());
      if (!m) return refuse("bad-request");
      if (m.t === "ping") return line.say({ t: "pong", at: m.at });
      const failed = (error: unknown) => {
        console.error(error);
        refuse("busy");
      };
      if (m.t !== "hello") return void act(m).catch(failed);
      if (greeted) return refuse("bad-request");
      greeted = true;
      return void hello(m).catch(failed);
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(patience);
      clearInterval(pulse);
      clearInterval(refill);
      if (waiting) rooms.queue.leave(line, now());
      room?.lose(seat, line, now());
      room = null;
    });
  };

  return rooms;
}
