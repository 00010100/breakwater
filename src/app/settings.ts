import { PAINTS, type PaintId, paintOf } from "../game/content/paints";
import type { TrapId } from "../game/content/weapons";
import { CAMERA_MODES, type CameraMode } from "../game/render/camera";
import type { SteeringMode } from "./platform/input";

export interface Settings {
  camera: CameraMode;
  steering: SteeringMode;
  debug: boolean;
  /** Что стоит сзади. */
  trap: TrapId;
  sound: boolean;
  /** Цвет кузова. */
  paint: PaintId;
  /** auto упрощает графику сама, если кадров мало. */
  quality: Quality;
  /** Сколько заездов начато: первые два идут с подсказками по кнопкам. */
  races: number;
}

export type Quality = "auto" | "simple" | "full";

const KEY = "breakwater.settings";
const DEFAULTS: Settings = {
  camera: CAMERA_MODES[0],
  steering: "buttons",
  debug: false,
  trap: "oil",
  sound: true,
  paint: PAINTS[0].id,
  quality: "auto",
  races: 0,
};

/** Настройки живут в браузере. Если хранилище недоступно, работают до перезагрузки. */
export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
    return {
      // Прежние «track» и «fixed» сюда не входят: у всех, кто играл раньше, включится спокойный вид.
      camera: CAMERA_MODES.find((mode) => mode === saved.camera) ?? DEFAULTS.camera,
      steering: saved.steering === "drag" ? "drag" : DEFAULTS.steering,
      debug: saved.debug === true,
      trap: saved.trap === "mine" ? "mine" : DEFAULTS.trap,
      sound: saved.sound !== false,
      paint: paintOf(String(saved.paint)).id,
      quality: saved.quality === "simple" || saved.quality === "full" ? saved.quality : DEFAULTS.quality,
      races: Number.isFinite(saved.races) ? Math.max(0, Number(saved.races)) : 0,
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
