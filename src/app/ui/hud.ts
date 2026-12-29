import type { Match } from "../../game/match";
import type { CameraMode } from "../../game/render/camera";
import { localVelocity } from "../../game/sim/car";
import type { TrapId } from "../../game/content/weapons";
import { gapSeconds } from "../../game/sim/standings";
import type { Cause, SimEvent } from "../../game/sim/types";
import type { WeaponPads } from "../platform/input";
import type { FpsCounter } from "../fps";
import type { SteeringMode } from "../platform/input";
import type { Settings } from "../settings";
import { el } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";
import { WeaponHud } from "./weapons";

const CAMERA_LABEL: Record<CameraMode, string> = {
  track: "за трасою",
  fixed: "нерухома",
};
const STEERING_LABEL: Record<SteeringMode, string> = {
  buttons: "кнопки",
  drag: "слайд",
};
export const TRAP_LABEL: Record<TrapId, string> = { oil: "олива", mine: "міна" };
/** В нас попали. */
const HURT: Record<Cause, string> = {
  rocket: "Влучила ракета",
  mine: "Підірвалися на міні",
  oil: "Слизько!",
};

/** Сколько секунд держать короткое сообщение. */
const NOTE_SECONDS = 1.4;
/** Сколько секунд после старта видно «Старт!». */
const GO_SECONDS = 0.8;

export interface HudActions {
  toggleCamera(): void;
  toggleSteering(): void;
  toggleTrap(): void;
  toggleSound(): void;
  toggleDebug(): void;
  reset(): void;
  restart(): void;
}

interface Row {
  row: HTMLElement;
  dot: HTMLElement;
  name: HTMLElement;
  gap: HTMLElement;
}

const setText = (node: HTMLElement, text: string): void => {
  if (node.textContent !== text) node.textContent = text;
};

/** Экран заезда поверх canvas. Обновляет только изменившийся текст. */
export class Hud {
  private readonly place: HTMLElement;
  private readonly lap: HTMLElement;
  private readonly time: HTMLElement;
  private readonly best: HTMLElement;
  private readonly rows: Row[];
  private readonly note: HTMLElement;
  private readonly lights: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly camera: HTMLElement;
  private readonly steering: HTMLElement;
  private readonly trap: HTMLElement;
  private readonly sound: HTMLElement;
  private readonly debug: HTMLElement;
  private readonly pads: HTMLElement;
  private readonly weapons: WeaponHud;
  private readonly names: Map<string, string>;
  private noteLeft = 0;

  constructor(root: HTMLElement, match: Match, actions: HudActions) {
    const race = el("div", "hud race", root);
    const top = el("div", "top", race);
    this.place = el("div", "place", top);
    this.lap = el("div", "lap", top);
    this.time = el("div", "time", race);
    this.best = el("div", "best", race);
    const table = el("div", "table", race);
    this.rows = match.teams.map(() => {
      const row = el("div", "row", table);
      return {
        row,
        dot: el("i", "dot", row),
        name: el("span", "name", row),
        gap: el("span", "gap", row),
      };
    });
    this.note = el("div", "note", root);
    this.lights = el("div", "lights", root);

    this.names = new Map(match.teams.map((t) => [t.id, t.name]));

    // На телефоне меню свёрнуто в одну кнопку: место справа нужно оружию.
    const menu = el("div", "menu", root);
    const button = (onClick: () => void, text = "", closes = false) => {
      const b = el("button", "", menu);
      b.textContent = text;
      b.addEventListener("click", () => {
        onClick();
        if (closes) menu.classList.remove("open");
        // Иначе пробел и Enter снова нажмут кнопку во время заезда.
        b.blur();
      });
      return b;
    };
    button(() => menu.classList.toggle("open"), "☰ Меню").classList.add("fold");
    this.camera = button(actions.toggleCamera);
    this.steering = button(actions.toggleSteering);
    this.trap = button(actions.toggleTrap);
    this.sound = button(actions.toggleSound);
    this.debug = button(actions.toggleDebug);
    button(actions.reset, "На трасу [R]", true);
    button(actions.restart, "Заново [T]", true);

    this.stats = el("div", "hud stats", root);
    this.pads = el("div", "pads", root);
    for (const name of ["left", "right", "drag"]) el("div", `pad ${name}`, this.pads);
    this.weapons = new WeaponHud(root, el("div", "pad brake", this.pads));
  }

  /** Кнопки правой руки: по ним ввод узнаёт, куда попал палец. */
  get weaponPads(): WeaponPads {
    return this.weapons.pads;
  }

  showSettings(s: Settings): void {
    this.camera.textContent = `Камера: ${CAMERA_LABEL[s.camera]} [C]`;
    this.steering.textContent = `Кермо: ${STEERING_LABEL[s.steering]} [V]`;
    this.trap.textContent = `Пастка: ${TRAP_LABEL[s.trap]} [X]`;
    this.sound.textContent = `Звук: ${s.sound ? "так" : "ні"} [M]`;
    this.debug.textContent = `Відладка: ${s.debug ? "так" : "ні"} [F]`;
    this.pads.dataset.mode = s.steering;
  }

  onEvents(events: readonly SimEvent[]): void {
    for (const e of events) {
      if (e.type === "lap") this.say(`Коло ${formatTime(e.record.time)}`, 2.5);
      if (e.type === "strip") this.say("+ заряд");
      if (e.type === "return") this.say("Повернули на трасу");
      if (e.type === "denied") {
        this.weapons.refuse(e.slot);
        if (e.reason === "energy") this.say("Немає зарядів", 0.8);
      }
      if (e.type === "hurt" && e.result === "breach") this.say("Пробій броні!", 1.4, "bad");
      if (e.type === "hurt" && e.result === "hit") {
        this.say(`${HURT[e.cause]} · ${this.names.get(e.by)}`, NOTE_SECONDS, "bad");
      }
      if (e.type === "scored" && e.result !== "immune") {
        const what = e.result === "breach" ? "Пробій" : e.cause === "oil" ? "На оливі" : "Влучання";
        this.say(`${what}: ${this.names.get(e.target)}`, NOTE_SECONDS, "good");
      }
    }
  }

  /** Ловушку сменили посреди гонки. */
  trapLater(trap: TrapId): void {
    this.say(`З наступного заїзду: ${TRAP_LABEL[trap]}`);
  }

  /** Новый заезд: убрать сообщения прошлого. */
  reset(): void {
    this.noteLeft = 0;
    this.note.className = "note";
    this.weapons.reset();
  }

  private say(text: string, seconds = NOTE_SECONDS, tone = ""): void {
    this.note.textContent = text;
    this.note.className = `note on ${tone}`;
    this.noteLeft = seconds;
  }

  /** Каждый кадр: отсчёт, место, таймер и сообщения. */
  frame(match: Match, frameSeconds: number): void {
    const { sim, player } = match;
    const { race } = player;
    this.showLights(sim.countdown, race.time);
    setText(this.place, `${sim.placeOf(player)}/${sim.racers.length}`);
    setText(this.lap, `Коло ${Math.min(sim.laps, Math.max(1, race.lap))}/${sim.laps}`);
    setText(this.time, formatTime(race.finish ?? race.time));
    setText(this.best, race.best === null ? "" : `Найкраще ${formatTime(race.best)}`);
    this.showTable(match);
    this.weapons.frame(match, frameSeconds);

    if (player.wrongWay && race.finish === null) {
      this.note.textContent = "Не туди! Розвертайся";
      this.note.className = "note on warn";
      this.noteLeft = 0.3;
    } else if (this.noteLeft > 0) {
      this.noteLeft -= frameSeconds;
      if (this.noteLeft <= 0) this.note.className = "note";
    }
  }

  private showLights(countdown: number, raceTime: number): void {
    const on = countdown > 0 || raceTime < GO_SECONDS;
    this.lights.classList.toggle("on", on);
    this.lights.classList.toggle("go", countdown === 0);
    if (on) setText(this.lights, countdown > 0 ? String(Math.ceil(countdown - 1e-6)) : "Старт!");
  }

  /** Все машины по местам. Отрыв от игрока: минус — впереди него, плюс — позади. */
  private showTable(match: Match): void {
    const { sim, player, teams } = match;
    const mine = sim.order.indexOf(player);
    sim.order.forEach((racer, i) => {
      const { row, dot, name, gap } = this.rows[i];
      const team = teams[sim.racers.indexOf(racer)];
      row.classList.toggle("me", racer === player);
      const color = cssColor(team.color);
      if (dot.dataset.color !== color) {
        dot.dataset.color = color;
        dot.style.background = color;
      }
      setText(name, `${i + 1}. ${team.name}`);
      const seconds = i < mine ? gapSeconds(racer, player) : gapSeconds(player, racer);
      if (racer === player || seconds === null) setText(gap, "");
      // Обогнали уже после последних ворот: точного отрыва ещё нет.
      else if (seconds <= 0) setText(gap, "поруч");
      else setText(gap, formatGap(i < mine ? -seconds : seconds));
    });
  }

  /** Дважды в секунду: скорость и числа для отладки. */
  slow(match: Match, fps: FpsCounter, debug: boolean): void {
    const { sim, player } = match;
    const { car, race, location } = player;
    const { forward, lateral } = localVelocity(car);
    let text = `FPS ${fps.fps.toFixed(0)}  ${Math.max(0, forward * 3.6).toFixed(0)} км/год`;
    if (debug) {
      const slip = (Math.atan2(lateral, Math.max(1, Math.abs(forward))) * 180) / Math.PI;
      const { progress, offset, path } = location;
      const section = sim.track.def.sections.find((s) => progress >= s.from && progress < s.to);
      text +=
        `\nнайгірший кадр ${fps.worstMs.toFixed(1)} мс` +
        `\nзанос ${slip.toFixed(0)}°  кермо ${car.steer.toFixed(2)}` +
        `\n${section?.name ?? ""}  ${progress.toFixed(0)} м  ${path}  ${offset.toFixed(1)}` +
        `\nворота ${race.nextGate}  дотиків ${race.touches}  смуг ${race.strips.length}`;
    }
    setText(this.stats, text);
  }
}
