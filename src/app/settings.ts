import type { CameraMode } from "../game/render/camera";
import type { SteeringMode } from "./platform/input";

export interface Settings {
  camera: CameraMode;
  steering: SteeringMode;
  debug: boolean;
}

const KEY = "breakwater.settings";
const DEFAULTS: Settings = { camera: "track", steering: "buttons", debug: false };

/** Настройки живут в браузере. Если хранилище недоступно, работают до перезагрузки. */
export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
    return {
      camera: saved.camera === "fixed" ? "fixed" : DEFAULTS.camera,
      steering: saved.steering === "drag" ? "drag" : DEFAULTS.steering,
      debug: saved.debug === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Приватный режим или запрет хранилища: просто не запоминаем.
  }
}
