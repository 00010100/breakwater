import { type Loadout, TRAPS } from "../../game/content/weapons";
import { ITEMS } from "../../game/content/items";
import type { RaceLike } from "../../game/match";
import type { Fighter } from "../../game/sim/fighter";
import { localVelocity } from "../../game/sim/car";
import type { Guard } from "../../game/render/camera";
import { gapSeconds } from "../../game/sim/standings";
import { type Cause, type Denial, landed, type SimEvent } from "../../game/sim/types";
import type { FpsCounter } from "../fps";
import type { SteerPads, WeaponPads } from "../platform/input";
import type { StickState } from "../platform/stick";
import { type KeyMap, mapOf } from "../platform/keymap";
import type { Settings } from "../settings";
import type { Rival } from "../trialRide";
import { keyHints } from "./controls";
import { button, el, icon, setText } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";
import { ICONS } from "./icons";
import { DriftGauge } from "./driftGauge";
import { MiniMap } from "./minimap";
import { Alerts } from "./alerts";
import type { Danger } from "./danger";
import { NO_SCREEN, type ScreenView, type Spot } from "./screen";
import { StickView } from "./stick";
import { Streaks } from "./streaks";
import { TargetBars } from "./targets";
import { WeaponHud } from "./weapons";
import { ITEM_NAME, ITEM_TEXT, MODULE_NAME } from "./words";

/** В нас попали. */
const HURT: Record<Exclude<Cause, "oil">, string> = {
  rocket: "Влучила ракета",
  shotgun: "Дістали з дробовика",
  mine: "Підірвалися на міні",
  impulse: "Відкинула хвиля",
  interceptor: "Наздогнав перехоплювач",
  emp: "Сповільнив ЕМІ",
};

/** Чем закончилась своя атака, если цель не пробита. */
const SCORED: Partial<Record<Cause, string>> = { oil: "На мастилі", impulse: "Відкинули", emp: "ЕМІ" };

/** Почему слот не сработал. Про перезарядку и пустой слот хватает самой кнопки. */
const REFUSED: Partial<Record<Denial, string>> = { energy: "Немає зарядів", full: "Броня повна", breach: "Зачекай, пробій", room: "Тут не можна", jammed: "Зброю вимкнено", air: "Не в повітрі" };

/** Масло: сколько хода оно сняло на самом деле. На малой скорости сразу не снимает ничего. */
const oiled = (slowed: number): string => (slowed > 0 ? `Мастило · −${Math.round(slowed * 100)}%` : "Мастило");

/** Сколько секунд держать короткое сообщение. */
const NOTE_SECONDS = 1;
/** Сколько секунд после старта видно «Старт!». */
const GO_SECONDS = 0.8;
/** Новое сообщение не перебивает более важное: об угрозе говорим раньше, чем о заряде. */
const RANK = { warn: 4, bad: 3, guard: 3, "": 2, good: 1, charge: 1 } as const;
type Tone = keyof typeof RANK;
/** Слово «Ракета!» появляется за столько секунд до попадания и живёт, пока она летит. */
const THREAT = { from: 1.2, seconds: 0.15 };
/** За столько до удара подсвечиваем кнопку готовой мины, секунды. */
const MINE_AT = 0.6;
/** По сети нажатие доходит позже, поэтому подсвечиваем раньше, но не больше чем на столько. */
const LAG_MOST = 0.15;
/** Световой след от сбитого ящика к третьему слоту: сколько летит и сколько за ним огоньков. */
const COMET = { seconds: 0.4, tail: 5, lag: 0.05 };
/** Отрыв не меняется дольше этого — он уже промежуточный, секунды. */
const STALE_SECONDS = 4;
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
  /** Чей это отрыв и сколько секунд он уже не меняется. */
  kept: { text: string; since: number };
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
  private readonly skid: DriftGauge;
  private readonly streaks: Streaks;
  private readonly targets: TargetBars;
  private readonly alerts: Alerts;
  /** Время пути до сервера в сетевой гонке. */
  private readonly net: HTMLElement;
  private readonly rows: Row[];
  private readonly note: HTMLElement;
  /** Сцепление возвращается после масла, а скорость — после ЭМИ. */
  private readonly grip: HTMLElement;
  private readonly gripFill: HTMLElement;
  private readonly gripName: HTMLElement;
  private readonly lights: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly keys: HTMLElement;
  private keymap!: KeyMap;
  /** Что стоит спереди и сзади: этими словами подписаны клавиши. */
  private armed: readonly [string, string] = ["", ""];
  private readonly pads: HTMLElement;
  private readonly steer: SteerPads;
  private readonly stick: StickView;
  /** Сколько нажатие идёт до сервера, секунды. */
  private lag = 0;
  private readonly map: MiniMap;
  private readonly weapons: WeaponHud;
  private names = new Map<string, string>();
  /** Испытание: оружия нет, соперник только призрак. */
  private solo = false;
  private rival: Rival | null = null;
  private noteLeft = 0;
  private noteRank = 0;
  private readonly comets: HTMLElement[];
  /** Где кнопки: последний замер. Каждый кадр его не повторяем, он заставляет браузер пересчитывать вёрстку. */
  private corners: Guard | null = null;
  /** Откуда и куда летит след и сколько уже летит, секунды. */
  private flight: { from: Spot; to: Spot; age: number } | null = null;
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
    this.streaks = new Streaks(root);
    this.targets = new TargetBars(root, cars);
    this.alerts = new Alerts(root);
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
        kept: { text: "", since: 0 },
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
    this.gripName = el("span", "", this.grip);
    this.gripFill = el("i", "", el("div", "bar", this.grip));
    this.lights = el("div", "lights", root);

    const speed = el("div", "speed frame", root);
    this.speed = el("b", "", speed);
    el("span", "", speed, "км/год");
    this.skid = new DriftGauge(root);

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
    this.steer.zone = el("div", "stick-zone", this.pads);
    this.stick = new StickView(this.pads);
    this.weapons = new WeaponHud(root, pad("brake", ICONS.brake, "гальмо"));
    this.comets = Array.from({ length: COMET.tail }, () => el("i", "comet", root));
  }

  /** Стик под пальцем. null — палец не лежит. */
  drawStick(state: StickState | null): void {
    this.stick.draw(state);
  }

  /** Кнопки правой руки: по ним ввод узнаёт, куда попал палец. */
  get weaponPads(): WeaponPads {
    return this.weapons.pads;
  }

  get steerPads(): SteerPads {
    return this.steer;
  }

  /** Измерить, какие нижние углы экрана заняты кнопками: туда машина не заезжает. null — экрана заезда нет. */
  guard(): Guard | null {
    return (this.corners = this.measure());
  }

  private measure(): Guard | null {
    const { innerWidth: w, innerHeight: h } = window;
    const block = (nodes: readonly (Element | undefined)[]) => {
      const boxes = nodes.flatMap((n) => (n ? [n.getBoundingClientRect()] : [])).filter((b) => b.width > 0);
      return { from: Math.min(w, ...boxes.map((b) => b.left)), to: Math.max(0, ...boxes.map((b) => b.right)), top: Math.min(h, ...boxes.map((b) => b.top)) };
    };
    const right = block(Object.values(this.weapons.pads));
    const left = block([...this.pads.querySelectorAll(".left, .right, .stick")]);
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
    this.lag = Math.min(LAG_MOST, (seconds ?? 0) / 2);
    setText(this.net, seconds === null ? "" : `${Math.round(seconds * 1000)} мс`);
    this.net.classList.toggle("bad", seconds !== null && seconds > 0.2);
  }

  show(on: boolean): void {
    this.root.classList.toggle("on", on);
  }

  /** simple — графика упрощена: лишнего на экране не рисуем. */
  sync(s: Settings, simple = false): void {
    this.streaks.allowed = s.streaks && !simple;
    this.pads.dataset.mode = s.steering;
    this.stick.root.classList.toggle("blind", !s.showStick);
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
        this.say(`Коло ${formatTime(e.record.time)}${e.record.eased ? " · поза заліком" : ""}${patch ? ` · броня +${patch.armour}` : ""}`, 2.5);
      }
      if (e.type === "patched" && !events.some((q) => q.type === "lap")) this.say(`Броня +${e.armour}`, NOTE_SECONDS, "good");
      if (e.type === "strip") this.say("+ заряд", NOTE_SECONDS, "charge");
      if (e.type === "return") this.say("Повернули на трасу");
      if (e.type === "denied") {
        this.weapons.refuse(e.slot);
        if (REFUSED[e.reason]) this.say(REFUSED[e.reason]!, 0.8);
      }
      // На первых заездах заодно и что предмет делает.
      if (e.type === "pickup") {
        const what = `${e.how === "rocket" ? "Ящик збито · " : ""}${ITEM_NAME[e.item]}`;
        this.say(this.teach ? `${what} · ${ITEM_TEXT[e.item]}` : what, this.teach ? 2.4 : e.how === "rocket" ? 0.8 : NOTE_SECONDS, "good");
      }
      if (e.type === "dumped") this.say(`Викинуто: ${ITEM_NAME[e.item].toLowerCase()}`, 1);
      if (e.type === "swapped") this.say(`${e.why === "leader" ? "Ти перший" : "Воювати ні з ким"}: замість «${ITEM_NAME[e.from]}» тепер ${ITEM_NAME[e.item].toLowerCase()}`, 2.2);
      if (e.type === "discharged") this.say(`ЕМІ · уражено ${e.hits}/${e.of}`, NOTE_SECONDS, "good");
      if (e.type === "swatted") this.say("Ракету збито хвилею!", NOTE_SECONDS, "guard");
      if (e.type === "hurt" && e.result === "blocked") this.say("Щит витримав", NOTE_SECONDS, "guard");
      if (e.type === "hurt" && e.result === "breach") this.say("Пробій броні!", NOTE_SECONDS, "bad");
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

  /** Выстрел игрока взял ящик в точке from, доли экрана: оттуда к третьему слоту летит след. */
  fly(from: Spot | null): void {
    const { left, top, width, height } = this.weapons.pads.boost.getBoundingClientRect();
    if (!from || width === 0) return;
    this.flight = { from: { x: from.x * window.innerWidth, y: from.y * window.innerHeight }, to: { x: left + width / 2, y: top + height / 2 }, age: 0 };
  }

  private drawFlight(frameSeconds: number): void {
    const { flight } = this;
    if (!flight) return;
    flight.age += frameSeconds;
    this.comets.forEach((node, i) => {
      const t = (flight.age - i * COMET.lag) / COMET.seconds;
      const on = t >= 0 && t <= 1;
      node.style.opacity = on ? String(1 - i / COMET.tail) : "0";
      if (!on) return;
      const k = t * t * (3 - 2 * t);
      const x = flight.from.x + (flight.to.x - flight.from.x) * k;
      // Дугой: след не чиркает по дороге.
      const y = flight.from.y + (flight.to.y - flight.from.y) * k - Math.sin(Math.PI * t) * 40;
      node.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px) translate(-50%, -50%) scale(${(1 - i * 0.14).toFixed(2)})`;
    });
    if (flight.age > COMET.seconds + COMET.tail * COMET.lag) this.flight = null;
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
    this.flight = null;
    for (const node of this.comets) node.style.opacity = "0";
    for (const { kept } of this.rows) kept.since = 0;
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
  frame(match: RaceLike, frameSeconds: number, resume: number, screen: ScreenView = NO_SCREEN, ghostAt: { x: number; y: number } | null = null): void {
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
      this.showTable(match, frameSeconds);
      this.targets.frame(match, frameSeconds, screen);
    }
    this.showHold(player.fighter);
    if (this.skid.frame(player.drift) === 2 && !this.solo) this.say("Ідеальний дрифт!", NOTE_SECONDS, "good");
    this.streaks.frame(player, frameSeconds === 0 || resume > 0);
    this.drawFlight(frameSeconds);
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

    if (this.solo) this.alerts.hide();
    else {
      const danger = this.alerts.frame(match, screen, this.corners, frameSeconds);
      this.weapons.frame(match, frameSeconds, danger !== null && !danger.ahead && danger.eta <= MINE_AT + this.lag);
      if (frameSeconds > 0) this.warn(match, danger);
    }
    if (player.wrongWay && race.finish === null) {
      this.say("Не туди! Розвертайся", 0.3, "warn");
    } else if (this.noteLeft > 0) {
      this.noteLeft -= frameSeconds;
      if (this.noteLeft <= 0) this.note.className = "note";
    }
  }

  /** Словами говорим о том, что вот-вот ударит: о ракете и о чужом разряде ЭМИ. */
  private warn({ sim, player }: RaceLike, danger: Danger | null): void {
    if (player.race.finish !== null) return;
    const rocket = danger && danger.eta <= THREAT.from ? danger : null;
    const charge = sim.field.charges.find((c) => c.owner !== player);
    if (rocket) this.say(rocket.homing ? "Перехоплювач!" : "Ракета!", THREAT.seconds, "bad");
    else if (charge) this.say(`Зараз ударить ЕМІ · ${this.names.get(charge.owner.id)}`, THREAT.seconds, "warn");
  }

  /** Что сейчас держит машину и когда отпустит. */
  private showHold({ emp, slide }: Fighter): void {
    const left = emp > 0 ? emp / ITEMS.emp.seconds : slide / TRAPS.oil.slide;
    this.grip.classList.toggle("on", left > 0);
    this.grip.classList.toggle("shock", emp > 0);
    if (left <= 0) return;
    setText(this.gripName, emp > 0 ? "ЕМІ" : "Зчеплення");
    this.gripFill.style.width = `${Math.round((1 - left) * 100)}%`;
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
  private showTable(match: RaceLike, frameSeconds: number): void {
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
      // Отрыв считается на воротах. Долго не меняется — помечаем, что он старый.
      const { kept, row } = this.rows[i];
      const text = `${racer.id} ${gap}`;
      kept.since = kept.text === text ? kept.since + frameSeconds : 0;
      kept.text = text;
      const old = gap !== "" && kept.since > STALE_SECONDS;
      row.classList.toggle("old", old);
      this.fill(this.rows[i], team.name, team.color, old ? `~${gap}` : gap, racer === player);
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
