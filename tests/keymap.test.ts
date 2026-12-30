import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Action,
  actionOf,
  ACTIONS,
  assign,
  bindable,
  chooseScheme,
  conflictOf,
  DEFAULT_KEYS,
  keyName,
  type KeySettings,
  mapOf,
  PRESETS,
  repairKeys,
} from "../src/app/platform/keymap";
import { loadSettings, saveSettings } from "../src/app/settings";

describe("раскладка клавиш", () => {
  it("две готовые раскладки: пробел тормозит, стреляет другая рука", () => {
    expect(mapOf(DEFAULT_KEYS)).toMatchObject({ left: "ArrowLeft", right: "ArrowRight", brake: "Space", front: "KeyQ", rear: "KeyE", boost: "KeyR", camera: "KeyC", closer: "Equal", farther: "Minus" });
    expect(PRESETS.ad).toMatchObject({ left: "KeyA", right: "KeyD", brake: "Space", front: "KeyJ", rear: "KeyK", boost: "KeyL", camera: "KeyC" });
    for (const map of Object.values(PRESETS)) expect(new Set(Object.values(map)).size).toBe(ACTIONS.length);
  });

  it("назначение делает раскладку своей, готовая при этом не меняется", () => {
    const keys = assign(DEFAULT_KEYS, "front", "KeyF");
    expect(keys.scheme).toBe("custom");
    expect(mapOf(keys)).toEqual({ ...PRESETS.arrows, front: "KeyF" });
    expect(PRESETS.arrows.front).toBe("KeyQ");
    // Попробовал готовую и вернулся: своя на месте.
    const back = chooseScheme(chooseScheme(keys, "ad"), "custom");
    expect(mapOf(back).front).toBe("KeyF");
  });

  it("занятая клавиша: действия меняются местами, без клавиши не остаётся никто", () => {
    expect(conflictOf(DEFAULT_KEYS, "front", "Space")).toBe("brake");
    expect(conflictOf(DEFAULT_KEYS, "front", "KeyQ")).toBeNull();
    const keys = assign(DEFAULT_KEYS, "front", "Space");
    expect(mapOf(keys)).toMatchObject({ front: "Space", brake: "KeyQ" });
    let all: KeySettings = DEFAULT_KEYS;
    const codes = ["Space", "KeyE", "KeyR", "Minus", "ArrowLeft", "KeyC", "KeyZ"];
    ACTIONS.forEach((a, i) => (all = assign(all, a, codes[i % codes.length])));
    expect(new Set(Object.values(mapOf(all))).size).toBe(ACTIONS.length);
  });

  it("системные клавиши не назначаются, цифровой блок отдельный", () => {
    for (const code of ["Escape", "Tab", "Enter", "F5", "F12", "MetaLeft", "ControlRight", "AltLeft", ""]) {
      expect(bindable(code), code).toBe(false);
      expect(assign(DEFAULT_KEYS, "front", code)).toBe(DEFAULT_KEYS);
    }
    const keys = assign(assign(DEFAULT_KEYS, "front", "Digit1"), "rear", "Numpad1");
    expect(actionOf(mapOf(keys), "Digit1")).toBe("front");
    expect(actionOf(mapOf(keys), "Numpad1")).toBe("rear");
  });

  it("подписи коротких и длинных клавиш", () => {
    const names = ["KeyQ", "Digit7", "Space", "ArrowLeft", "Numpad4", "NumpadAdd", "Minus", "ShiftRight"].map(keyName);
    expect(names).toEqual(["Q", "7", "Пробіл", "←", "Num 4", "Num +", "−", "Shift праворуч"]);
  });

  it("испорченная запись чинится, недостающее действие берёт стандартную клавишу", () => {
    expect(repairKeys(undefined)).toEqual(DEFAULT_KEYS);
    expect(repairKeys({ scheme: "ad", custom: 5 })).toEqual({ scheme: "ad", custom: null });
    const twice = { ...PRESETS.arrows, front: "KeyE" };
    expect(repairKeys({ scheme: "custom", custom: twice })).toEqual(DEFAULT_KEYS);
    const { boost: _, ...old } = { ...PRESETS.ad, front: "KeyF" } as Record<Action, string>;
    expect(mapOf(repairKeys({ scheme: "custom", custom: old }))).toEqual({ ...old, boost: "KeyR" });
  });
});

describe("настройки этого устройства", () => {
  const data = new Map<string, string>();
  beforeEach(() => {
    data.clear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("о новых клавишах узнаёт только тот, кто уже ездил со старыми, и один раз", () => {
    expect(loadSettings().keysNews).toBe(false);
    data.set("breakwater.settings", JSON.stringify({ races: 5, steering: "drag", cameraSet: 2, camera: "chase" }));
    const s = loadSettings();
    expect(s).toMatchObject({ keysNews: true, keys: DEFAULT_KEYS, steering: "drag", camera: "chase", races: 5 });
    // Закрыл игру, не прочитав: скажем в следующий раз.
    saveSettings(s);
    expect(loadSettings().keysNews).toBe(true);
    saveSettings({ ...s, keysNews: false });
    expect(loadSettings().keysNews).toBe(false);
  });

  it("своя раскладка переживает перезапуск", () => {
    const keys = assign(DEFAULT_KEYS, "boost", "ShiftLeft");
    saveSettings({ ...loadSettings(), keys });
    expect(loadSettings().keys).toEqual(keys);
  });
});
