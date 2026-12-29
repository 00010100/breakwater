import type { CameraMode } from "../../game/render/camera";
import { localVelocity } from "../../game/sim/car";
import type { Simulation } from "../../game/sim/sim";
import type { SimEvent } from "../../game/sim/types";
import type { FpsCounter } from "../fps";
import type { SteeringMode } from "../platform/input";
import type { Settings } from "../settings";

const CAMERA_LABEL: Record<CameraMode, string> = {
  track: "за трасою",
  fixed: "нерухома",
};
const STEERING_LABEL: Record<SteeringMode, string> = {
  buttons: "кнопки",
  drag: "слайд",
};

/** Сколько секунд держать короткое сообщение. */
const NOTE_SECONDS = 1.4;
const SHOWN_LAPS = 3;

export const formatTime = (seconds: number): string => {
  const hundredths = Math.floor(seconds * 100 + 1e-6);
  const m = Math.floor(hundredths / 6000);
  const s = Math.floor((hundredths % 6000) / 100);
  const h = hundredths % 100;
  return `${m}:${String(s).padStart(2, "0")}.${String(h).padStart(2, "0")}`;
};

export interface HudActions {
  toggleCamera(): void;
  toggleSteering(): void;
  toggleDebug(): void;
  reset(): void;
}

const el = (tag: string, className: string, parent: HTMLElement): HTMLElement => {
  const node = document.createElement(tag);
  node.className = className;
  parent.appendChild(node);
  return node;
};

/** Экран заезда поверх canvas. Обновляет только изменившийся текст. */
export class Hud {
  private readonly lap: HTMLElement;
  private readonly time: HTMLElement;
  private readonly best: HTMLElement;
  private readonly laps: HTMLElement;
  private readonly note: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly camera: HTMLElement;
  private readonly steering: HTMLElement;
  private readonly debug: HTMLElement;
  private readonly pads: HTMLElement;
  private noteLeft = 0;
  private shownLap = -1;

  constructor(root: HTMLElement, actions: HudActions) {
    const race = el("div", "hud race", root);
    this.lap = el("div", "lap", race);
    this.time = el("div", "time", race);
    this.best = el("div", "best", race);
    this.laps = el("div", "laps", race);
    this.note = el("div", "note", root);

    const menu = el("div", "menu", root);
    const button = (onClick: () => void, text = "") => {
      const b = el("button", "", menu);
      b.textContent = text;
      b.addEventListener("click", () => {
        onClick();
        // Иначе пробел и Enter снова нажмут кнопку во время заезда.
        b.blur();
      });
      return b;
    };
    this.camera = button(actions.toggleCamera);
    this.steering = button(actions.toggleSteering);
    this.debug = button(actions.toggleDebug);
    button(actions.reset, "На трасу [R]");

    this.stats = el("div", "hud stats", root);
    this.pads = el("div", "pads", root);
    for (const name of ["left", "right", "drag", "brake"]) el("div", `pad ${name}`, this.pads);
  }

  showSettings(s: Settings): void {
    this.camera.textContent = `Камера: ${CAMERA_LABEL[s.camera]} [C]`;
    this.steering.textContent = `Кермо: ${STEERING_LABEL[s.steering]} [V]`;
    this.debug.textContent = `Відладка: ${s.debug ? "так" : "ні"} [F]`;
    this.pads.dataset.mode = s.steering;
  }

  onEvents(events: readonly SimEvent[]): void {
    for (const e of events) {
      if (e.type === "lap") this.say(`Коло ${formatTime(e.record.time)}`, 2.5);
      if (e.type === "strip") this.say("+ заряд");
      if (e.type === "return") this.say("Повернули на трасу");
    }
  }

  private say(text: string, seconds = NOTE_SECONDS): void {
    this.note.textContent = text;
    this.note.className = "note on";
    this.noteLeft = seconds;
  }

  /** Каждый кадр: таймер и сообщения, список кругов только на финише. */
  frame(sim: Simulation, frameSeconds: number): void {
    this.time.textContent = formatTime(sim.race.lapTime);
    if (sim.race.lap !== this.shownLap) this.showLaps(sim);
    if (sim.wrongWay) {
      this.note.textContent = "Не туди! Розвертайся";
      this.note.className = "note on warn";
      this.noteLeft = 0.3;
    } else if (this.noteLeft > 0) {
      this.noteLeft -= frameSeconds;
      if (this.noteLeft <= 0) this.note.className = "note";
    }
  }

  private showLaps(sim: Simulation): void {
    const { race } = sim;
    this.shownLap = race.lap;
    this.lap.textContent = race.lap === 0 ? "Старт" : `Коло ${race.lap}`;
    this.best.textContent = race.best === null ? "" : `Найкраще ${formatTime(race.best)}`;
    const first = Math.max(0, race.laps.length - SHOWN_LAPS);
    this.laps.textContent = race.laps
      .slice(first)
      .map((l, i) => {
        const strips = `${l.strips}/${sim.track.strips.length}`;
        return `${first + i + 1}. ${formatTime(l.time)}  дотиків ${l.touches}  смуг ${strips}`;
      })
      .join("\n");
  }

  /** Дважды в секунду: скорость и числа для отладки. */
  slow(sim: Simulation, fps: FpsCounter, debug: boolean): void {
    const { forward, lateral } = localVelocity(sim.car);
    let text = `FPS ${fps.fps.toFixed(0)}  ${Math.max(0, forward * 3.6).toFixed(0)} км/год`;
    if (debug) {
      const slip = (Math.atan2(lateral, Math.max(1, Math.abs(forward))) * 180) / Math.PI;
      const { progress, offset, path } = sim.location;
      const section = sim.track.def.sections.find((s) => progress >= s.from && progress < s.to);
      text +=
        `\nнайгірший кадр ${fps.worstMs.toFixed(1)} мс` +
        `\nзанос ${slip.toFixed(0)}°  кермо ${sim.car.steer.toFixed(2)}` +
        `\n${section?.name ?? ""}  ${progress.toFixed(0)} м  ${path}  ${offset.toFixed(1)}` +
        `\nворота ${sim.race.nextGate}  дотиків ${sim.race.touches}`;
    }
    this.stats.textContent = text;
  }
}
