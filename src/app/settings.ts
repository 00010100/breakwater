import { CAMERA_MODES, type CameraMode, snapDistance } from "../game/render/camera";
import type { SteeringMode } from "./platform/input";
import { DEFAULT_KEYS, type KeySettings, repairKeys } from "./platform/keymap";

export interface Settings {
  camera: CameraMode;
  /** Дистанция вида сзади, доля обычной. */
  distance: number;
  /** Кадр расширяется на скорости. Выключено: движение кадра укачивает. */
  dynamic: boolean;
  steering: SteeringMode;
  /** На телефоне есть отдельная кнопка «выбросить предмет». Свайп вниз работает и без неё. */
  dumpButton: boolean;
  /** Раскладка клавиш этого устройства. */
  keys: KeySettings;
  /** Клавиши с прошлого раза стали другими, и игрок об этом ещё не знает. */
  keysNews: boolean;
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
  distance: 1,
  dynamic: false,
  steering: "buttons",
  dumpButton: false,
  keys: DEFAULT_KEYS,
  keysNews: false,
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
    const races = Number.isFinite(saved.races) ? Math.max(0, Number(saved.races)) : 0;
    return {
      camera: CAMERA_MODES.find((mode) => mode === camera) ?? DEFAULTS.camera,
      distance: snapDistance(saved.distance),
      dynamic: saved.dynamic === true,
      steering: saved.steering === "drag" ? "drag" : DEFAULTS.steering,
      dumpButton: saved.dumpButton === true,
      keys: repairKeys(saved.keys),
      // До версии 0.2 раскладка не хранилась, а пробел стрелял.
      keysNews: saved.keys === undefined ? races > 0 : saved.keysNews === true,
      debug: saved.debug === true,
      sound: saved.sound !== false,
      quality: saved.quality === "simple" || saved.quality === "full" ? saved.quality : DEFAULTS.quality,
      races,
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
