import { CAMERA_MODES, type CameraMode, snapDistance, USUAL_DISTANCE } from "../game/render/camera";
import { DRIFT } from "../game/content/drift";
import type { SteeringMode } from "./platform/input";
import { type StickFeel, TRAVELS } from "./platform/stick";
import { DEFAULT_KEYS, type KeySettings, repairKeys } from "./platform/keymap";

export interface Settings {
  camera: CameraMode;
  /** Дистанция вида сзади, доля обычной. */
  distance: number;
  /** Камера держит машину на одном месте экрана. false — кадр едет по дороге сам, как раньше. */
  tied: boolean;
  /** Кадр расширяется на скорости. Выключено: движение кадра укачивает. */
  dynamic: boolean;
  /** Короткие потоки по краям кадра при нитро и ускорении за дрифт. */
  streaks: boolean;
  /** Дрифт: короткое нажатие тормоза в повороте срывает машину в занос. */
  drift: boolean;
  steering: SteeringMode;
  /** Чувствительность стика. */
  feel: StickFeel;
  /** Стик виден. Выключено: палец ведут вслепую. */
  showStick: boolean;
  /** На телефоне ещё не спрашивали, чем рулить. */
  steerNews: boolean;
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
  /** Сколько заездов начато. */
  races: number;
  /** Сколько из них прошло с подсказками по нынешним правилам. */
  taught: number;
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
/**
 * Номер правил, о которых говорят подсказки. Увеличить, когда кнопки или
 * предметы поменялись: кто уже играл, увидит подсказки ещё на одном заезде.
 */
const RULES_SET = 4;
/** Новичку подсказки показывают столько заездов подряд. */
export const TEACH_RACES = 2;
const DEFAULTS: Settings = {
  camera: CAMERA_MODES[0],
  distance: USUAL_DISTANCE,
  tied: true,
  dynamic: false,
  streaks: true,
  drift: DRIFT.usual,
  steering: "buttons",
  feel: "standard",
  showStick: true,
  steerNews: true,
  dumpButton: false,
  keys: DEFAULT_KEYS,
  keysNews: false,
  debug: false,
  sound: true,
  quality: "auto",
  races: 0,
  taught: 0,
  free: false,
  server: false,
};

/** Настройки живут в браузере. Если хранилище недоступно, работают до перезагрузки. */
export function loadSettings(): Settings {
  try {
    const kept = localStorage.getItem(KEY);
    // Новый профиль. Кто уже играл, у того дистанция остаётся прежней.
    if (kept === null) return { ...DEFAULTS };
    const saved = JSON.parse(kept) as Partial<Omit<Settings, "steering">> & { steering?: string; cameraSet?: number; rulesSet?: number };
    const camera = saved.cameraSet === CAMERA_SET ? saved.camera : undefined;
    const races = Number.isFinite(saved.races) ? Math.max(0, Number(saved.races)) : 0;
    return {
      camera: CAMERA_MODES.find((mode) => mode === camera) ?? DEFAULTS.camera,
      distance: snapDistance(saved.distance),
      tied: saved.tied !== false,
      dynamic: saved.dynamic === true,
      streaks: saved.streaks !== false,
      drift: typeof saved.drift === "boolean" ? saved.drift : DEFAULTS.drift,
      ...steeringOf(saved),
      dumpButton: saved.dumpButton === true,
      keys: repairKeys(saved.keys),
      // До версии 0.2 раскладка не хранилась, а пробел стрелял.
      keysNews: saved.keys === undefined ? races > 0 : saved.keysNews === true,
      debug: saved.debug === true,
      sound: saved.sound !== false,
      quality: saved.quality === "simple" || saved.quality === "full" ? saved.quality : DEFAULTS.quality,
      races,
      taught: saved.rulesSet === RULES_SET ? Math.max(0, Number(saved.taught) || 0) : races > 0 ? TEACH_RACES - 1 : 0,
      free: saved.free === true,
      server: saved.server === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/**
 * До версии 0.5 стик назывался «Слайд» и требовал 60 px на полный руль: это
 * теперешнее «Плавно». Кто уже играл, у того схема прежняя и вопроса нет.
 */
function steeringOf({ steering, feel, showStick, steerNews }: Partial<Omit<Settings, "steering">> & { steering?: string }) {
  const slid = steering === "drag";
  return {
    steering: slid || steering === "stick" ? ("stick" as const) : DEFAULTS.steering,
    feel: feel !== undefined && feel in TRAVELS ? feel : slid ? ("soft" as const) : DEFAULTS.feel,
    showStick: showStick !== false,
    steerNews: steerNews === true,
  };
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...settings, cameraSet: CAMERA_SET, rulesSet: RULES_SET }));
  } catch {
    // Приватный режим или запрет хранилища: просто не запоминаем.
  }
}
