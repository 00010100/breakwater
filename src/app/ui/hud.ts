import type { Loadout } from "../../game/content/weapons";
import type { Match } from "../../game/match";
import { localVelocity } from "../../game/sim/car";
import { gapSeconds } from "../../game/sim/standings";
import type { Cause, SimEvent } from "../../game/sim/types";
import type { FpsCounter } from "../fps";
import type { SteerPads, WeaponPads } from "../platform/input";
import type { Settings } from "../settings";
import { button, el, icon, setText } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";
import { ICONS } from "./icons";
import { MiniMap } from "./minimap";
import { WeaponHud } from "./weapons";
import { MODULE_NAME } from "./words";

/** В нас попали. */
const HURT: Record<Cause, string> = {
  rocket: "Влучила ракета",
  shotgun: "Дістали з дробовика",
  mine: "Підірвалися на міні",
  oil: "Слизько!",
};

/** Сколько секунд держать короткое сообщение. */
const NOTE_SECONDS = 1.4;
/** Сколько секунд после старта видно «Старт!». */
const GO_SECONDS = 0.8;
/** Сколько секунд гонки держится подсказка по кнопкам. */
const KEYS_SECONDS = 9;
/** Мини-карта обновляется 15 раз в секунду: чаще глаз не заметит. */
const MAP_STEP = 1 / 15;

const KEYS: readonly [string, string][] = [
  ["A D", "кермо"],
  ["S", "гальмо"],
  ["Пробіл", "ракета"],
  ["Shift", "пастка"],
];

interface Row {
  row: HTMLElement;
  dot: HTMLElement;
  name: HTMLElement;
  gap: HTMLElement;
}

/** Экран заезда поверх canvas. Обновляет только изменившийся текст. */
export class Hud {
  private readonly root: HTMLElement;
  private readonly place: HTMLElement;
  private readonly lap: HTMLElement;
  private readonly time: HTMLElement;
  private readonly best: HTMLElement;
  private readonly rows: Row[];
  private readonly note: HTMLElement;
  private readonly lights: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly keys: HTMLElement;
  /** Подписи под клавишами оружия: что стоит спереди и сзади. */
  private readonly weaponKeys: { front: HTMLElement; rear: HTMLElement };
  private readonly pads: HTMLElement;
  private readonly steer: SteerPads;
  private readonly map: MiniMap;
  private readonly weapons: WeaponHud;
  private names = new Map<string, string>();
  private noteLeft = 0;
  private sinceMap = MAP_STEP;
  /** Подсказка по кнопкам на первых заездах. */
  private teach = false;

  constructor(parent: HTMLElement, cars: number, onPause: () => void) {
    const root = el("div", "race-hud", parent);
    this.root = root;
    const standing = el("div", "standing", root);
    const place = el("div", "place", standing);
    this.place = el("b", "", place);
    el("span", "", place, `/${cars}`);
    this.lap = el("div", "lap", standing);
    const table = el("div", "table", standing);
    this.rows = Array.from({ length: cars }, () => {
      const row = el("div", "line", table);
      return {
        row,
        dot: el("i", "dot", row),
        name: el("span", "name", row),
        gap: el("span", "gap", row),
      };
    });

    const corner = el("div", "corner", root);
    this.map = new MiniMap(corner);
    const pause = button("pause", corner, "", onPause);
    pause.setAttribute("aria-label", "Пауза");
    icon(ICONS.pause, pause);
    this.time = el("div", "time", corner);
    this.best = el("div", "best", corner);

    this.note = el("div", "note", root);
    this.lights = el("div", "lights", root);

    this.keys = el("div", "keys", root);
    const names = KEYS.map(([key, name]) => {
      const item = el("span", "item", this.keys);
      for (const k of key.split(" ")) el("kbd", "", item, k);
      return el("span", "", item, name);
    });
    this.weaponKeys = { front: names[2], rear: names[3] };
    el("span", "item soft", this.keys, "газ автоматичний");

    this.stats = el("div", "stats", root);
    this.pads = el("div", "pads", root);
    const pad = (name: string, svg: string, label: string) => {
      const node = el("div", `pad ${name}`, this.pads);
      if (svg) icon(svg, node);
      el("span", "label", node, label);
      return node;
    };
    this.steer = { left: pad("left", ICONS.left, "ліворуч"), right: pad("right", ICONS.right, "праворуч") };
    const drag = pad("drag", ICONS.left, "веди пальцем");
    icon(ICONS.right, drag);
    this.weapons = new WeaponHud(root, pad("brake", ICONS.brake, "гальмо"));
  }

  /** Кнопки правой руки: по ним ввод узнаёт, куда попал палец. */
  get weaponPads(): WeaponPads {
    return this.weapons.pads;
  }

  get steerPads(): SteerPads {
    return this.steer;
  }

  /** Другая трасса: новая карта и названия команд. */
  bind(match: Match): void {
    this.map.setTrack(match.sim.track);
    this.names = new Map(match.teams.map((t) => [t.id, t.name]));
  }

  show(on: boolean): void {
    this.root.classList.toggle("on", on);
  }

  sync(s: Settings): void {
    this.pads.dataset.mode = s.steering;
    this.stats.classList.toggle("on", s.debug);
  }

  onEvents(events: readonly SimEvent[]): void {
    for (const e of events) {
      if (e.type === "lap") this.say(`Коло ${formatTime(e.record.time)}`, 2.5);
      if (e.type === "strip") this.say("+ заряд", NOTE_SECONDS, "charge");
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
        const what = e.result === "breach" ? "Пробій" : e.cause === "oil" ? "На мастилі" : "Влучання";
        this.say(`${what}: ${this.names.get(e.target)}`, NOTE_SECONDS, "good");
      }
    }
  }

  /** Новый заезд: убрать сообщения прошлого. teach — показать подсказку по кнопкам. */
  reset(teach: boolean, { front, rear }: Loadout): void {
    this.teach = teach;
    this.noteLeft = 0;
    this.note.className = "note";
    this.sinceMap = MAP_STEP;
    setText(this.weaponKeys.front, MODULE_NAME[front.kind].toLowerCase());
    setText(this.weaponKeys.rear, MODULE_NAME[rear.kind].toLowerCase());
    this.weapons.reset();
  }

  say(text: string, seconds = NOTE_SECONDS, tone = ""): void {
    this.note.textContent = text;
    this.note.className = `note on ${tone}`;
    this.noteLeft = seconds;
  }

  /** Каждый кадр: отсчёт, место, таймер и сообщения. resume — отсчёт после паузы. */
  frame(match: Match, frameSeconds: number, resume: number): void {
    const { sim, player } = match;
    const { race } = player;
    this.showLights(resume > 0 ? resume : sim.countdown, race.time, resume > 0);
    setText(this.place, String(sim.placeOf(player)));
    setText(this.lap, `Коло ${Math.min(sim.laps, Math.max(1, race.lap))}/${sim.laps}`);
    setText(this.time, formatTime(race.finish ?? race.time));
    setText(this.best, race.best === null ? "" : `Найкраще ${formatTime(race.best)}`);
    this.showTable(match);
    this.weapons.frame(match, frameSeconds);
    const teaching = this.teach && race.time < KEYS_SECONDS;
    this.root.classList.toggle("teach", teaching);

    this.sinceMap += frameSeconds;
    if (this.sinceMap >= MAP_STEP) {
      this.sinceMap = 0;
      this.map.setCars(
        sim.racers.map((r, i) => ({ x: r.car.x, y: r.car.y, color: cssColor(match.teams[i].color), me: r === player })),
      );
    }

    if (player.wrongWay && race.finish === null) {
      this.say("Не туди! Розвертайся", 0.3, "warn");
    } else if (this.noteLeft > 0) {
      this.noteLeft -= frameSeconds;
      if (this.noteLeft <= 0) this.note.className = "note";
    }
  }

  private showLights(countdown: number, raceTime: number, resuming: boolean): void {
    const on = countdown > 0 || (!resuming && raceTime < GO_SECONDS);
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
      setText(name, team.name);
      const seconds = i < mine ? gapSeconds(racer, player) : gapSeconds(player, racer);
      if (racer === player || seconds === null) setText(gap, "");
      // Обогнали уже после последних ворот: точного отрыва ещё нет.
      else if (seconds <= 0) setText(gap, "поруч");
      else setText(gap, formatGap(i < mine ? -seconds : seconds));
    });
  }

  /** Дважды в секунду: числа для отладки. */
  slow(match: Match, fps: FpsCounter, draws: number): void {
    const { sim, player } = match;
    const { car, race, location } = player;
    const { forward, lateral } = localVelocity(car);
    const slip = (Math.atan2(lateral, Math.max(1, Math.abs(forward))) * 180) / Math.PI;
    const { progress, offset, path } = location;
    const section = sim.track.def.sections.find((s) => progress >= s.from && progress < s.to);
    setText(
      this.stats,
      `FPS ${fps.fps.toFixed(0)}  ${Math.max(0, forward * 3.6).toFixed(0)} км/год` +
        `\nнайгірший кадр ${fps.worstMs.toFixed(1)} мс  викликів ${draws}` +
        `\nзанос ${slip.toFixed(0)}°  кермо ${car.steer.toFixed(2)}` +
        `\n${section?.name ?? ""}  ${progress.toFixed(0)} м  ${path}  ${offset.toFixed(1)}` +
        `\nворота ${race.nextGate}  дотиків ${race.touches}  смуг ${race.strips.length}`,
    );
  }
}
