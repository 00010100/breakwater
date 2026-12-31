import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FrameWatch } from "../src/app/quality";
import { RESUME_SECONDS, Session } from "../src/app/session";
import { loadSettings, saveSettings, TEACH_RACES } from "../src/app/settings";
import { pathData } from "../src/app/ui/minimap";
import { armourText, featsText } from "../src/app/ui/words";
import { SHERSHEN } from "../src/game/content/cars";
import { assignPaints, PAINTS } from "../src/game/content/paints";
import { PLAYER, RIVALS } from "../src/game/content/rivals";
import { loadoutOf, STOCK, tuneCar } from "../src/game/content/upgrades";
import { Match } from "../src/game/match";
import { countFeats, noFeats } from "../src/game/shots";
import { loadPhysics } from "../src/game/sim/sim";
import { createCommands, type SimEvent } from "../src/game/sim/types";
import { newSim, track } from "./helpers";

describe("что на экране", () => {
  it("заезд идёт только на экране гонки без паузы и поворота", () => {
    const s = new Session();
    expect(s.running).toBe(false);
    s.go("race");
    expect(s.running).toBe(true);
    s.pause();
    expect(s.running).toBe(false);
    s.go("garage");
    expect(s.paused).toBe(false);
    s.pause();
    expect(s.paused).toBe(false);
  });

  it("после паузы посреди гонки машину отдают через отсчёт", () => {
    const s = new Session();
    s.go("race");
    s.pause();
    s.unpause(true);
    expect(s.running).toBe(false);
    s.tick(RESUME_SECONDS / 2);
    expect(s.running).toBe(false);
    s.tick(RESUME_SECONDS / 2);
    expect(s.running).toBe(true);
  });

  it("до старта второй отсчёт не нужен", () => {
    const s = new Session();
    s.go("race");
    s.pause();
    s.unpause(false);
    expect(s.running).toBe(true);
  });

  it("поворот телефона останавливает заезд и просит повернуть обратно", () => {
    const s = new Session();
    s.go("race");
    s.setTall(true, true);
    expect(s.turnScreen).toBe(true);
    s.tick(10);
    expect(s.running).toBe(false);
    s.setTall(false, true);
    expect(s.turnScreen).toBe(false);
    expect(s.running).toBe(false);
    s.tick(RESUME_SECONDS);
    expect(s.running).toBe(true);
  });

  it("в меню телефон можно держать как угодно", () => {
    const s = new Session();
    s.setTall(true, false);
    expect(s.turnScreen).toBe(false);
  });
});

describe("автоматическое упрощение графики", () => {
  const run = (watch: FrameWatch, fps: number, seconds: number) => {
    let asked = 0;
    for (let i = 0; i < fps * seconds; i++) if (watch.tick(1 / fps)) asked += 1;
    return asked;
  };

  it("при 60 и 50 FPS ничего не меняет", () => {
    expect(run(new FrameWatch(), 60, 30)).toBe(0);
    expect(run(new FrameWatch(), 50, 30)).toBe(0);
  });

  it("при 30 FPS просит упростить один раз", () => {
    expect(run(new FrameWatch(), 30, 30)).toBe(1);
  });

  it("одну заминку прощает", () => {
    const watch = new FrameWatch();
    expect(run(watch, 60, 5) + run(watch, 25, 2.5) + run(watch, 60, 20)).toBe(0);
  });
});

describe("настройки", () => {
  const store = (text: string | null) => {
    const data = { text };
    vi.stubGlobal("localStorage", {
      getItem: () => data.text,
      setItem: (_: string, value: string) => (data.text = value),
    });
    return data;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("запись прошлого этапа читается, камера становится новой основной", () => {
    store('{"camera":"track","steering":"drag","debug":false,"trap":"mine","sound":false}');
    expect(loadSettings()).toMatchObject({
      camera: "iso",
      // «Слайд» стал стиком, полный руль по-прежнему на 60 px.
      steering: "stick",
      feel: "soft",
      showStick: true,
      steerNews: false,
      debug: false,
      sound: false,
      quality: "auto",
      races: 0,
      free: false,
      server: false,
    });
  });

  it("новый основной вид включается один раз и у тех, кто раньше выбрал камеру", () => {
    store('{"camera":"calm","races":7}');
    const settings = loadSettings();
    expect(settings).toMatchObject({ camera: "iso", races: 7 });
    // Дальше выбор игрока не трогаем.
    saveSettings({ ...settings, camera: "calm" });
    expect(loadSettings().camera).toBe("calm");
  });

  it("дрифт выключен, пока игрок его не включит, а полосы по краям видны, пока не выключит", () => {
    store('{"camera":"calm","races":7}');
    const settings = loadSettings();
    expect(settings).toMatchObject({ drift: false, streaks: true, dynamic: false, tied: true });
    saveSettings({ ...settings, drift: true, streaks: false, tied: false });
    expect(loadSettings()).toMatchObject({ drift: true, streaks: false, tied: false });
  });

  it("испорченная запись не ломает запуск", () => {
    for (const text of ["", "null", "[1", '{"paint":7,"races":"x","quality":"ultra","trap":"laser"}']) {
      store(text);
      expect(loadSettings()).toMatchObject({ races: 0, quality: "auto", free: false });
    }
  });

  it("новый профиль начинает с дистанции 1,15×, у остальных она прежняя", () => {
    store(null);
    expect(loadSettings().distance).toBe(1.15);
    // До версии 0.3 эта запись значила обычную дистанцию.
    store('{"camera":"chase","races":4}');
    expect(loadSettings().distance).toBe(1);
    store('{"camera":"chase","distance":0.85,"races":4}');
    expect(loadSettings().distance).toBe(0.85);
  });

  it("подсказки: новичку два заезда, после обновления правил ещё один", () => {
    const left = () => TEACH_RACES - loadSettings().taught;
    store(null);
    expect(left()).toBe(2);
    store('{"races":7}');
    expect(left()).toBe(1);
    saveSettings({ ...loadSettings(), taught: TEACH_RACES });
    expect(left()).toBe(0);
  });

  it("кнопка выброса на телефоне включается по желанию", () => {
    store('{"races":7}');
    expect(loadSettings().dumpButton).toBe(false);
    saveSettings({ ...loadSettings(), dumpButton: true });
    expect(loadSettings().dumpButton).toBe(true);
  });

  it("настройки переживают перезагрузку", () => {
    store(null);
    saveSettings({ ...loadSettings(), quality: "simple", free: true, races: 3, camera: "slow" });
    expect(loadSettings()).toMatchObject({ quality: "simple", free: true, races: 3, camera: "slow" });
  });
});

describe("цвета машин", () => {
  it.each(PAINTS.map((p) => [p.name, p] as const))("%s у игрока: на трассе четыре разных цвета", (_, paint) => {
    const teams = assignPaints([PLAYER, ...RIVALS], paint.id);
    expect(teams[0].color).toBe(paint.color);
    expect(new Set(teams.map((t) => t.color)).size).toBe(4);
    expect(teams.map((t) => t.name)).toEqual([PLAYER, ...RIVALS].map((t) => t.name));
  });
});

describe("мини-карта и гараж", () => {
  beforeAll(loadPhysics);

  it("линия карты повторяет трассу, север вверху", () => {
    const d = pathData(track.main, true);
    const points = d.slice(1, -1).split("L").map((p) => p.split(" ").map(Number));
    expect(d.startsWith("M") && d.endsWith("Z")).toBe(true);
    const start = track.main.at(0);
    expect(points[0][0]).toBeCloseTo(start.x, 0);
    expect(points[0][1]).toBeCloseTo(-start.y, 0);
    let length = 0;
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      length += Math.hypot(q[0] - p[0], q[1] - p[1]);
    });
    expect(length / track.main.length).toBeGreaterThan(0.98);
    expect(length / track.main.length).toBeLessThan(1.02);
  });

  it("броня в шапке гаража та же, что получит машина в заезде: 116 = 100 + 16", () => {
    const levels = { ...STOCK, hull: 3 as const };
    expect(armourText(SHERSHEN, levels)).toEqual({ total: "116", parts: "100 + 16" });
    expect(armourText(SHERSHEN, STOCK)).toEqual({ total: "100", parts: "" });
    const match = new Match(track, 1, { car: tuneCar(SHERSHEN, levels), loadout: loadoutOf("rocket", "oil") });
    expect(String(match.player.fighter.armour)).toBe(armourText(SHERSHEN, levels).total);
  });

  it("подробности итогов: перехваты, ловушки, ящики", () => {
    const feats = noFeats();
    const mine = { type: "scored", target: "car1", damage: 40, result: "hit" };
    countFeats(feats, "player", [{ type: "intercept" }, { type: "pickup", item: "emp", row: "quay", place: 4 }, { ...mine, cause: "mine" }, { ...mine, cause: "rocket" }] as SimEvent[], []);
    countFeats(feats, "player", [{ type: "pickup", item: "nitro", row: "fork", place: 3 }, { type: "pickup", item: "nitro", row: "water", place: 3 }, { type: "dumped" }, { ...mine, cause: "oil" }, { ...mine, cause: "mine", result: "blocked" }] as SimEvent[], []);
    expect(feats).toMatchObject({ intercepts: 1, mines: 1, oils: 1, picked: ["emp", "nitro", "nitro"], dumped: 1 });
    expect(featsText(feats)).toEqual([
      "Пастки: на твоїх мінах 1 · на мастилі 1 · ракет збито міною 1",
      "Ящики: підібрано 3 · застосовано 0 · викинуто 1",
      "Дісталося: ЕМІ, нітро ×2",
    ]);
  });

  it("разгон 0–80 в гараже совпадает с физикой: 3,2 с", () => {
    const sim = newSim();
    const cmd = createCommands();
    while (Math.hypot(sim.car.vx, sim.car.vy) < 80 / 3.6 && sim.time < 10) sim.step(cmd);
    expect(sim.time).toBeCloseTo(3.2, 1);
    expect(Math.round(SHERSHEN.maxSpeed * 3.6)).toBe(112);
  });
});
