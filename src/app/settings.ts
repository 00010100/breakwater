import { CAMERA_MODES, type CameraMode } from "../game/render/camera";
import type { SteeringMode } from "./platform/input";

export interface Settings {
  camera: CameraMode;
  steering: SteeringMode;
  debug: boolean;
  sound: boolean;
  /** auto упрощает графику сама, если кадров мало. */
  quality: Quality;
  /** Сколько заездов начато: первые два идут с подсказками по кнопкам. */
  races: number;
  /** Режим свободного выбора для тестовых сборок. */
  free: boolean;
  /** Прогресс ведёт сервер. */
  server: boolean;
}

export type Quality = "auto" | "simple" | "full";

const KEY = "breakwater.settings";
/**
 * Номер набора камер. Увеличить, когда основным становится новый вид:
 * тогда он один раз включится и у тех, кто уже выбирал камеру.
 */
const CAMERA_SET = 2;
const DEFAULTS: Settings = {
  camera: CAMERA_MODES[0],
  steering: "buttons",
  debug: false,
  sound: true,
  quality: "auto",
  races: 0,
  free: false,
  server: false,
};

/** Настройки живут в браузере. Если хранилище недоступно, работают до перезагрузки. */
export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings> & { cameraSet?: number };
    const camera = saved.cameraSet === CAMERA_SET ? saved.camera : undefined;
    return {
      camera: CAMERA_MODES.find((mode) => mode === camera) ?? DEFAULTS.camera,
      steering: saved.steering === "drag" ? "drag" : DEFAULTS.steering,
      debug: saved.debug === true,
      sound: saved.sound !== false,
      quality: saved.quality === "simple" || saved.quality === "full" ? saved.quality : DEFAULTS.quality,
      races: Number.isFinite(saved.races) ? Math.max(0, Number(saved.races)) : 0,
      free: saved.free === true,
      server: saved.server === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...settings, cameraSet: CAMERA_SET }));
  } catch {
    // Приватный режим или запрет хранилища: просто не запоминаем.
  }
}
