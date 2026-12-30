import { type Loadout, TRAPS } from "../../game/content/weapons";
import type { RaceLike } from "../../game/match";
import { localVelocity } from "../../game/sim/car";
import type { Guard } from "../../game/render/camera";
import { gapSeconds } from "../../game/sim/standings";
import { threatsTo } from "../../game/sim/threats";
import { type Cause, type Denial, landed, type SimEvent } from "../../game/sim/types";
import type { FpsCounter } from "../fps";
import type { SteerPads, WeaponPads } from "../platform/input";
import { type KeyMap, mapOf } from "../platform/keymap";
import type { Settings } from "../settings";
import type { Rival } from "../trialRide";
import { keyHints } from "./controls";
import { button, el, icon, setText } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";
import { ICONS } from "./icons";
import { MiniMap } from "./minimap";
import { TargetBars, type TopOf } from "./targets";
import { WeaponHud } from "./weapons";
import { ITEM_NAME, ITEM_TEXT, MODULE_NAME } from "./words";

/** В нас попали. */
const HURT: Record<Exclude<Cause, "oil">, string> = {
  rocket: "Влучила ракета",
  shotgun: "Дістали з дробовика",
  mine: "Підірвалися на міні",
  impulse: "Відкинув імпульс",
  interceptor: "Наздогнав перехоплювач",
  emp: "Зброю вимкнув ЕМІ",
};

/** Чем закончилась своя атака, если цель не пробита. */
const SCORED: Partial<Record<Cause, string>> = { oil: "На мастилі", impulse: "Відкинули", emp: "ЕМІ" };

/** Почему слот не сработал. Про перезарядку и пустой слот хватает самой кнопки. */
const REFUSED: Partial<Record<Denial, string>> = { energy: "Немає зарядів", full: "Броня повна", breach: "Зачекай, пробій", room: "Немає місця", jammed: "Зброю вимкнено" };

/** Масло: сколько хода оно сняло на самом деле. На малой скорости сразу не снимает ничего. */
const oiled = (slowed: number): string => (slowed > 0 ? `Мастило · −${Math.round(slowed * 100)}%` : "Мастило");

/** Сколько секунд держать короткое сообщение. */
const NOTE_SECONDS = 1.4;
/** Сколько секунд после старта видно «Старт!». */
const GO_SECONDS = 0.8;
/** Новое сообщение не перебивает более важное: об угрозе говорим раньше, чем о заряде. */
const RANK = { warn: 4, bad: 3, guard: 3, "": 2, good: 1, charge: 1 } as const;
type Tone = keyof typeof RANK;
/** Предупреждение о ракете живёт, пока она летит. */
const THREAT_SECONDS = 0.15;
/** Сколько секунд гонки держится подсказка по кнопкам. */
const KEYS_SECONDS = 9;
/** А на этой секунде — подсказка про ящики: до первого ряда ещё далеко. */
const CRATES_AT = 1;
/** Мини-карта обновляется 15 раз в секунду: чаще глаз не заметит. */
const MAP_STEP = 1 / 15;

interface Row {
  row: HTMLElement;
  flag: HTMLElement;
  dot: HTMLElement;
  name: HTMLElement;
  gap: HTMLElement;
}

/** Экран заезда поверх canvas. Обновляет только изменившийся текст. */
export class Hud {
  private readonly root: HTMLElement;
  private readonly place: HTMLElement;
  private readonly cars: HTMLElement;
  private readonly lap: HTMLElement;
  private readonly time: HTMLElement;
  private readonly best: HTMLElement;
  private readonly speed: HTMLElement;
  private readonly targets: TargetBars;
  /** Время пути до сервера в сетевой гонке. */
  private readonly net: HTMLElement;
  private readonly rows: Row[];
  private readonly note: HTMLElement;
  /** Сцепление возвращается после масла. */
  private readonly grip: HTMLElement;
  private readonly gripFill: HTMLElement;
  private readonly lights: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly keys: HTMLElement;
  private keymap!: KeyMap;
  /** Что стоит спереди и сзади: этими словами подписаны клавиши. */
  private armed: readonly [string, string] = ["", ""];
  private readonly pads: HTMLElement;
  private readonly steer: SteerPads;
  private readonly map: MiniMap;
  private readonly weapons: WeaponHud;
  private names = new Map<string, string>();
  /** Испытание: оружия нет, соперник только призрак. */
  private solo = false;
  private rival: Rival | null = null;
  private noteLeft = 0;
  private noteRank = 0;
  private race: RaceLike | null = null;
  private sinceMap = MAP_STEP;
  /** Подсказка по кнопкам на первых заездах. */
  private teach = false;
  /** Про ящики на этом заезде уже сказали. */
  private told = false;

  constructor(parent: HTMLElement, cars: number, onPause: () => void) {
    const root = el("div", "race-hud", parent);
    this.root = root;
    // Полосы над машинами лежат под остальными панелями.
    this.targets = new TargetBars(root, cars);
    const standing = el("div", "standing", root);
    const board = el("div", "board", standing);
    const place = el("div", "place frame", board);
    this.place = el("b", "", place);
    this.cars = el("span", "", place);
    this.lap = el("b", "", el("div", "lap frame", board, "Коло"));
    const table = el("div", "table", standing);
    this.rows = Array.from({ length: cars }, () => {
      const row = el("div", "line", table);
      return {
        row,
        dot: el("i", "dot", row),
        name: el("span", "name", row),
        flag: icon(ICONS.flag, row, "flag"),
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
    this.net = el("div", "net", corner);

    this.note = el("div", "note", root);
    this.grip = el("div", "grip", root);
    el("span", "", this.grip, "Зчеплення");
    this.gripFill = el("i", "", el("div", "bar", this.grip));
    this.lights = el("div", "lights", root);

    const speed = el("div", "speed frame", root);
    this.speed = el("b", "", speed);
    el("span", "", speed, "км/год");

    this.keys = el("div", "keys", root);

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

  /** Какие нижние углы экрана заняты кнопками: туда машина не заезжает. null — экрана заезда нет. */
  guard(): Guard | null {
    const { innerWidth: w, innerHeight: h } = window;
    const block = (nodes: readonly (Element | undefined)[]) => {
      const boxes = nodes.flatMap((n) => (n ? [n.getBoundingClientRect()] : [])).filter((b) => b.width > 0);
      return { from: Math.min(w, ...boxes.map((b) => b.left)), to: Math.max(0, ...boxes.map((b) => b.right)), top: Math.min(h, ...boxes.map((b) => b.top)) };
    };
    const right = block(Object.values(this.weapons.pads));
    const left = block([...this.pads.querySelectorAll(".left, .right, .drag")]);
    if (right.from === w && left.to === 0) return null;
    return { left: { edge: left.to / w, top: left.to === 0 ? 2 : left.top / h }, right: { edge: right.from / w, top: right.from === w ? 2 : right.top / h } };
  }

  /** Другой заезд: карта и названия команд. solo — испытание без оружия, против призрака rival. */
  bind(race: RaceLike, solo = false, rival: Rival | null = null): void {
    this.race = race;
    this.map.setTrack(race.sim.track);
    this.names = new Map(race.teams.map((t) => [t.id, t.name]));
    this.solo = solo;
    this.rival = rival;
    this.setNet(null);
    this.root.classList.toggle("solo", solo);
    this.root.classList.toggle("alone", solo && rival === null);
    const cars = solo ? 2 : race.sim.racers.length;
    setText(this.cars, `/${cars}`);
    this.rows.forEach(({ row }, i) => row.classList.toggle("off", i >= cars));
  }

  /** Связь в сетевой гонке. seconds — путь до сервера и обратно, null — связи нет или гонка не сетевая. */
  setNet(seconds: number | null): void {
    setText(this.net, seconds === null ? "" : `${Math.round(seconds * 1000)} мс`);
    this.net.classList.toggle("bad", seconds !== null && seconds > 0.2);
  }

  show(on: boolean): void {
    this.root.classList.toggle("on", on);
  }

  sync(s: Settings): void {
    this.pads.dataset.mode = s.steering;
    this.weapons.dumpButton = s.dumpButton;
    const map = mapOf(s.keys);
    if (map !== this.keymap) {
      this.keymap = map;
      this.weapons.showKeys(map);
      this.drawKeys();
    }
    this.stats.classList.toggle("on", s.debug);
  }

  /** Подсказка первых заездов. Клавиши в ней те, что действуют сейчас. */
  private drawKeys(): void {
    this.keys.textContent = "";
    keyHints(this.keymap, ...this.armed).forEach(([keys, text], i) => {
      // Клавиши оружия подписаны и на самих кнопках: на узком экране их здесь нет.
      const item = el("span", i > 1 ? "item arm" : "item", this.keys);
      for (const k of keys) el("kbd", "", item, k);
      el("span", "", item, text);
    });
    el("span", "item soft", this.keys, "газ автоматичний");
  }

  onEvents(events: readonly SimEvent[]): void {
    const { race } = this;
    if (race && !this.solo) this.targets.onEvents(events, race);
    for (const e of events) {
      if (e.type === "lap") {
        const patch = events.find((q) => q.type === "patched");
        this.say(`Коло ${formatTime(e.record.time)}${patch ? ` · броня +${patch.armour}` : ""}`, 2.5);
      }
      if (e.type === "patched" && !events.some((q) => q.type === "lap")) this.say(`Броня +${e.armour}`, NOTE_SECONDS, "good");
      if (e.type === "strip") this.say("+ заряд", NOTE_SECONDS, "charge");
      if (e.type === "return") this.say("Повернули на трасу");
      if (e.type === "denied") {
        this.weapons.refuse(e.slot);
        if (REFUSED[e.reason]) this.say(REFUSED[e.reason]!, 0.8);
      }
      // На первых заездах заодно и что предмет делает.
      if (e.type === "pickup") this.say(this.teach ? `${ITEM_NAME[e.item]} · ${ITEM_TEXT[e.item]}` : ITEM_NAME[e.item], this.teach ? 2.4 : NOTE_SECONDS, "good");
      if (e.type === "dumped") this.say(`Викинуто: ${ITEM_NAME[e.item].toLowerCase()}`, 1);
      if (e.type === "swapped") this.say(`Ти перший: замість «${ITEM_NAME[e.from]}» — ${ITEM_NAME[e.item].toLowerCase()}`, 2.2);
      if (e.type === "hurt" && e.result === "blocked") this.say("Щит витримав", NOTE_SECONDS, "guard");
      if (e.type === "hurt" && e.result === "breach") this.say("Пробій броні!", 1.4, "bad");
      if (e.type === "hurt" && e.result === "hit") {
        this.say(e.cause === "oil" ? oiled(e.slowed) : `${HURT[e.cause]} · ${this.names.get(e.by)}`, NOTE_SECONDS, "bad");
      }
      if (e.type === "intercept") this.say("Перехоплено!", NOTE_SECONDS, "guard");
      if (e.type === "intercepted") this.say(`Ракету збила міна · ${this.names.get(e.by)}`, NOTE_SECONDS);
      // Когда цель на экране, о попадании говорит полоса над ней, а дорога остаётся открытой.
      if (e.type === "scored" && landed(e.result) && (e.cause === "oil" || !this.targets.sees(race?.sim.racers.findIndex((r) => r.id === e.target) ?? -1))) {
        const what = e.result === "breach" ? "Пробій" : (SCORED[e.cause] ?? "Влучання");
        this.say(`${what}: ${this.names.get(e.target)}`, NOTE_SECONDS, "good");
      }
    }
  }

  /** Новый заезд: убрать сообщения прошлого. teach — показать подсказку по кнопкам. */
  reset(teach: boolean, { front, rear }: Loadout): void {
    this.teach = teach;
    this.told = false;
    this.noteLeft = 0;
    this.note.className = "note";
    this.sinceMap = MAP_STEP;
    this.armed = [MODULE_NAME[front.kind].toLowerCase(), MODULE_NAME[rear.kind].toLowerCase()];
    this.drawKeys();
    this.weapons.reset();
    this.targets.reset();
  }

  say(text: string, seconds = NOTE_SECONDS, tone: Tone = ""): void {
    if (this.noteLeft > 0 && RANK[tone] < this.noteRank) return;
    this.noteRank = RANK[tone];
    setText(this.note, text);
    this.note.className = `note on ${tone}`;
    this.noteLeft = seconds;
  }

  /** Каждый кадр: отсчёт, место, таймер и сообщения. resume — отсчёт после паузы. */
  frame(match: RaceLike, frameSeconds: number, resume: number, topOf: TopOf, ghostAt: { x: number; y: number } | null = null): void {
    const { sim, player } = match;
    const { race } = player;
    this.showLights(resume > 0 ? resume : sim.countdown, race.time, resume > 0);
    if (!this.solo) setText(this.place, String(sim.placeOf(player)));
    setText(this.lap, `${Math.min(sim.laps, Math.max(1, race.lap))}/${sim.laps}`);
    setText(this.speed, String(Math.max(0, Math.round(localVelocity(player.car).forward * 3.6))));
    setText(this.time, formatTime(race.finish ?? race.time));
    setText(this.best, race.best === null ? "" : `Найкраще ${formatTime(race.best)}`);
    if (this.solo) this.showRival(match);
    else {
      this.showTable(match);
      this.weapons.frame(match, frameSeconds);
      this.targets.frame(match, frameSeconds, topOf);
    }
    const slide = player.fighter.slide;
    this.grip.classList.toggle("on", slide > 0);
    if (slide > 0) this.gripFill.style.width = `${Math.round((1 - slide / TRAPS.oil.slide) * 100)}%`;
    if (this.teach && !this.told && race.time > CRATES_AT) {
      this.told = true;
      if (!this.solo) this.say("Ящики «?» спільні: хто перший, той і взяв", 3);
    }
    const teaching = this.teach && race.time < KEYS_SECONDS;
    this.root.classList.toggle("teach", teaching);

    this.sinceMap += frameSeconds;
    if (this.sinceMap >= MAP_STEP) {
      this.sinceMap = 0;
      const cars = sim.racers
        .map((r, i) => ({ x: r.car.x, y: r.car.y, color: cssColor(match.teams[i].color), me: r === player, gone: r.gone }))
        .filter((c) => !c.gone);
      if (this.rival && ghostAt) cars.push({ ...ghostAt, color: cssColor(this.rival.color), me: false, gone: false });
      this.map.setCars(cars);
    }

    const rocket = this.solo ? undefined : threatsTo(sim, player).find((t) => t.flying);
    if (rocket && frameSeconds > 0) this.say(rocket.homing ? "Перехоплювач!" : "Ракета!", THREAT_SECONDS, "bad");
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

  /** Испытание: игрок и призрак. Кто впереди, решает время на последних общих воротах. */
  private showRival({ player, teams }: RaceLike): void {
    const { rival } = this;
    if (!rival) return;
    const i = Math.min(player.race.splits.length, rival.splits.length) - 1;
    // Первые ворота — сама линия старта, сравнивать ещё нечего.
    const behind = i < 1 ? 0 : player.race.splits[i] - rival.splits[i];
    const mine = behind > 0 ? 1 : 0;
    setText(this.place, String(mine + 1));
    this.fill(this.rows[mine], teams[0].name, teams[0].color, "", true);
    this.fill(this.rows[1 - mine], rival.name, rival.color, i < 1 ? "" : formatGap(-behind), false);
  }

  private fill({ row, dot, name, gap }: Row, title: string, tint: number, text: string, me: boolean, finished = false): void {
    row.classList.toggle("me", me);
    row.classList.toggle("done", finished);
    const color = cssColor(tint);
    if (dot.dataset.color !== color) {
      dot.dataset.color = color;
      dot.style.background = color;
    }
    setText(name, title);
    setText(gap, text);
  }

  /** Все машины по местам. Отрыв от игрока: минус — впереди него, плюс — позади. У финишировавших — их время. */
  private showTable(match: RaceLike): void {
    const { sim, player, teams } = match;
    const mine = sim.order.indexOf(player);
    sim.order.forEach((racer, i) => {
      const team = teams[sim.racers.indexOf(racer)];
      const seconds = i < mine ? gapSeconds(racer, player) : gapSeconds(player, racer);
      const { finish } = racer.race;
      if (finish !== null) return this.fill(this.rows[i], team.name, team.color, formatTime(finish), racer === player, true);
      let gap = "";
      // Обогнали уже после последних ворот: точного отрыва ещё нет.
      if (racer !== player && seconds !== null) gap = seconds <= 0 ? "поруч" : formatGap(i < mine ? -seconds : seconds);
      this.fill(this.rows[i], team.name, team.color, gap, racer === player);
    });
  }

  /** Дважды в секунду: числа для отладки. */
  slow(match: RaceLike, fps: FpsCounter, draws: number): void {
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
