import { CARS, carOf } from "../../game/content/cars";
import { cupDef } from "../../game/content/cups";
import { type Features, OFFLINE, openCups, openTracks } from "../../online/features";
import { LEVELS, levelOf } from "../../game/content/rivals";
import { trackInfo } from "../../game/content/tracks";
import type { Feats, Shots } from "../../game/shots";
import type { ResultRow, RoomRules, RoomView, SeatView, SeriesView } from "../../online/room";
import { inviteLink } from "../online/invite";
import type { NetRace } from "../online/netRace";
import type { Table } from "../online/room";
import { button, details, el, setText } from "./dom";
import { FINAL_HEAD, finalRows } from "./finals";
import { cssColor, formatGapMs, formatMs, pointsText } from "./format";
import { LinkRow } from "./share";
import { bestText, featsText, lapsText, shotsMore, shotsText } from "./words";

/** Столько секунд после финиша кнопка не нажимается: палец ещё лежит на руле. */
const GUARD_SECONDS = 0.7;

export interface RoomActions {
  leaveRoom(): void;
  readyRoom(on: boolean): void;
  setRules(rules: RoomRules): void;
  /** Отложить кубок до другого раза. */
  laterCup(): void;
  /** Ехать с ботами, не дожидаясь четвёртого. */
  takeBots(): void;
  /** Забрать место у другого окна или вернуться в комнату, где едет моя машина. */
  goThere(): void;
  /** Не ждать соперников, а проехать одному. */
  trainInstead(): void;
  /** После своего финиша смотреть за остальными. */
  watchNext(): void;
  copied(done: boolean): void;
}

type RuleId = "format" | "track" | "bots" | "level" | "own";

/** Комната: кто пришёл, кто готов, условия и ссылка. Здесь же очередь быстрой игры, итоги и таблица кубка. */
export class RoomSheet {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly facts: HTMLElement;
  private readonly left: HTMLElement;
  private readonly right: HTMLElement;
  private readonly rules: { root: HTMLElement; rows: Record<RuleId, HTMLElement> };
  private readonly brief: HTMLElement;
  private readonly more: { root: HTMLDetailsElement; list: HTMLElement };
  private readonly state: HTMLElement;
  private readonly link: LinkRow;
  private readonly leave: HTMLButtonElement;
  private readonly aside: HTMLButtonElement;
  private readonly go: HTMLButtonElement;
  private readonly actions: RoomActions;
  /** Какие трассы и кубки сейчас включены. */
  features: Features = OFFLINE;
  private onAside: () => void = () => undefined;
  private onGo: () => void = () => undefined;
  private shownFor = 0;
  private drawn = "";
  private now: RoomRules | null = null;

  constructor(parent: HTMLElement, actions: RoomActions) {
    this.actions = actions;
    this.root = el("div", "sheet results room-sheet", parent);
    const card = el("div", "panel", this.root);
    this.title = el("div", "headline", card);
    this.facts = el("div", "text", card);
    const body = el("div", "columns", card);
    const main = el("div", "side main", body);
    this.left = el("div", "final lines", main);
    this.link = new LinkRow(main, actions.copied);
    const side = el("div", "side", body);
    const rules = el("div", "options rules", side);
    const row = (name: string, id: RuleId) => {
      const node = button("option", rules, "", () => this.change(id));
      el("span", "", node, name);
      return el("b", "", node);
    };
    this.rules = {
      root: rules,
      rows: { format: row("Формат", "format"), track: row("Траса", "track"), bots: row("Вільні місця", "bots"), level: row("Боти", "level"), own: row("Машини", "own") },
    };
    this.right = el("div", "final standings", side);
    this.brief = el("div", "text details", card);
    this.more = details(card, this.root, "Деталі заїзду");
    this.state = el("div", "text state", card);
    const foot = el("div", "row", card);
    this.leave = button("second small", foot, "До меню", () => this.press(actions.leaveRoom));
    this.aside = button("second small", foot, "", () => this.press(() => this.onAside()));
    this.go = button("go", foot, "", () => this.press(() => this.onGo()));
  }

  get open(): boolean {
    return this.shownFor > 0;
  }

  private press(what: () => void): void {
    if (this.shownFor >= GUARD_SECONDS) what();
  }

  /** Enter: готов или реванш. */
  confirm(): void {
    if (!this.go.disabled && !this.go.classList.contains("off")) this.press(() => this.onGo());
  }

  /** Хозяин меняет одно условие: каждое нажатие — следующий вариант. */
  private change(id: RuleId): void {
    const { now } = this;
    if (!now) return;
    const after = <T>(list: readonly T[], at: number): T => list[(at + 1) % list.length];
    const cups = openCups(this.features);
    const tracks = openTracks(this.features);
    const next: Record<RuleId, () => Partial<RoomRules>> = {
      format: () => ({ cup: after([null, ...cups.map((c) => c.id)], cups.findIndex((c) => c.id === now.cup) + 1) }),
      track: () => ({ track: after(tracks, tracks.findIndex((t) => t.id === now.track)).id }),
      bots: () => ({ bots: !now.bots }),
      level: () => ({ level: after(LEVELS, LEVELS.findIndex((l) => l.id === now.level)).id }),
      own: () => ({ own: !now.own }),
    };
    this.actions.setRules({ ...now, ...next[id]() });
  }

  /** racing — на экране заезд, а не меню. watching — игрок закрыл итоги и смотрит за остальными. */
  frame(table: Table, shots: Shots, feats: Feats, frameSeconds: number, visible: boolean, racing: boolean, watching: boolean): void {
    const { room, race, queue, blocked } = table;
    const done = room !== null && (room.result !== null || (racing && race !== null && race.finished));
    const waiting = room !== null && room.phase !== "loading" && (done || !racing || room.phase === "lobby");
    const on = visible && (blocked !== null || queue !== null || (waiting && !(watching && room.result === null)));
    this.shownFor = on ? this.shownFor + frameSeconds : 0;
    this.root.classList.toggle("on", on);
    const held = this.shownFor < GUARD_SECONDS;
    this.leave.disabled = held;
    this.aside.disabled = held;
    this.go.disabled = held || this.go.dataset.wait === "1" || (!table.online && blocked === null);
    if (!on) return;
    if (blocked) return this.once(["blocked", blocked], () => this.drawBlocked(blocked.reason, blocked.code));
    if (queue) return this.once(["queue", queue, table.online], () => this.drawQueue(queue, table.online));
    if (!room) return;
    const live = done && race && !room.result ? finalRows(race) : null;
    this.once([room, live, table.online, shots.fired, feats], () => (done ? this.drawResult(room, race, shots, feats, table.online) : this.drawLobby(room, table.online)));
  }

  private once(state: unknown, draw: () => void): void {
    const key = JSON.stringify(state);
    if (key === this.drawn) return;
    this.drawn = key;
    this.left.textContent = this.right.textContent = "";
    this.root.classList.remove("won");
    this.left.classList.remove("lobby");
    this.link.set(null);
    this.rules.root.classList.add("off");
    this.right.classList.add("off");
    this.more.root.classList.add("off");
    setText(this.brief, "");
    this.go.dataset.wait = "";
    this.setAside(null);
    draw();
  }

  private setAside(what: { text: string; press: () => void } | null): void {
    this.aside.classList.toggle("off", what === null);
    if (what) setText(this.aside, what.text);
    this.onAside = what?.press ?? (() => undefined);
  }

  private setGo(text: string, press: (() => void) | null): void {
    setText(this.go, text);
    this.go.classList.toggle("off", text === "");
    this.go.dataset.wait = press ? "" : "1";
    this.onGo = press ?? (() => undefined);
  }

  // ─── Не пустили ───────────────────────────────────────────────────────

  private drawBlocked(reason: "elsewhere" | "racing", code: string | null): void {
    setText(this.title, reason === "elsewhere" ? "Кімнату вже відкрито" : "Твій заїзд ще триває");
    setText(this.facts, reason === "elsewhere" ? "Ти сидиш у ній в іншому вікні або на іншому пристрої." : `Твоя машина їде в кімнаті ${code ?? ""}. Двох місць один профіль не займає.`);
    setText(this.state, reason === "elsewhere" ? "Продовжиш тут, і там керування вимкнеться." : "Повернешся, і керуватимеш звідси.");
    this.setGo(reason === "elsewhere" ? "Продовжити тут" : "Повернутися", this.actions.goThere);
  }

  // ─── Быстрая игра ─────────────────────────────────────────────────────

  private drawQueue({ people, waited, offer, agreed, mine }: NonNullable<Table["queue"]>, online: boolean): void {
    setText(this.title, "Шукаємо суперників");
    setText(this.facts, `Чекають гравців: ${people} · ${Math.floor(waited / 60)}:${String(waited % 60).padStart(2, "0")} · машини заводські, у всіх рівні`);
    this.left.classList.add("lobby");
    for (let i = 0; i < 4; i++) cells(this.left, i === 0 ? "line me" : "line", [`${i + 1}`, i === 0 ? "Ти" : i < people ? "Гравець" : "Чекаємо…", "", ""]);
    const alone = people < 2;
    if (!online) setText(this.state, "Зв'язок пропав. Повертаємось…");
    else if (offer) setText(this.state, mine ? `Чекаємо згоди інших: ${agreed} з ${people}.` : "Людей поки не вистачає. Можна їхати з ботами, вони будуть підписані.");
    else setText(this.state, alone && waited > 20 ? "Поки що ти один. Можна почекати або проїхати тренування." : "Спершу шукаємо когось близького рівня, потім будь-кого.");
    this.setAside({ text: "Тренування", press: this.actions.trainInstead });
    this.setGo(offer ? (mine ? "Чекаємо…" : "З ботами") : "", offer && !mine ? this.actions.takeBots : null);
  }

  // ─── Лобби ────────────────────────────────────────────────────────────

  private drawLobby(room: RoomView, online: boolean): void {
    const { seats, you, rules, quick, series } = room;
    const me = seats[you];
    const host = me.kind === "human" && me.host;
    const ready = me.kind === "human" && me.ready;
    setText(this.title, series ? `${cupDef(series.cup).name} · етап ${series.done + 1}/${series.of}` : quick ? "Швидка гра" : `Кімната ${room.code}`);
    setText(this.facts, rulesText(rules));
    this.drawSeats(seats, you);
    this.now = rules;
    const fixed = !host || quick || series !== null;
    this.rules.root.classList.toggle("off", quick || series !== null);
    for (const row of Object.values(this.rules.rows)) (row.parentElement as HTMLButtonElement).disabled = fixed;
    const { rows } = this.rules;
    setText(rows.format, rules.cup ? cupDef(rules.cup).name : "Одна гонка");
    setText(rows.track, rules.cup ? `${cupDef(rules.cup).tracks.length} етапи` : trackInfo(rules.track).name);
    setText(rows.bots, rules.bots ? "Боти" : "Порожні");
    setText(rows.level, levelOf(rules.level).name);
    setText(rows.own, rules.own ? "Власний гараж" : "Рівні умови");
    if (series) this.drawSeries(series);
    const free = seats.some((s) => s.kind !== "human");
    this.link.set(!quick && free && !series ? inviteLink({ kind: "room", id: room.code }) : null);
    setText(this.state, lobbyState(room, online));
    this.setAside(series && series.done > 0 && host ? { text: "Відкласти кубок", press: this.actions.laterCup } : null);
    this.setGo(ready ? "Чекаємо…" : "Готовий", () => this.actions.readyRoom(!ready));
  }

  private drawSeats(seats: readonly SeatView[], you: number): void {
    this.left.classList.add("lobby");
    seats.forEach((s, i) => {
      if (s.kind === "free") return void el("em", "ping", cells(this.left, "line free", [`${i + 1}`, "Вільне місце", "", ""]));
      const car = CARS.some((c) => c.id === s.car) ? carOf(s.car).name : "";
      if (s.kind === "bot") return void el("em", "ping", cells(this.left, "line bot", [`${i + 1}`, s.name, car, "Бот"]));
      const word = !s.online ? "немає зв'язку" : s.ready ? "готовий" : "чекаємо";
      const row = cells(this.left, i === you ? "line me" : "line", [`${i + 1}`, s.name, car, word]);
      if (s.host) el("i", "star", row.children[1] as HTMLElement).title = "Господар кімнати";
      row.dataset.ready = String(s.ready);
      const ping = el("em", s.ping === null ? "ping" : s.ping > 200 ? "ping bad" : s.ping > 110 ? "ping fair" : "ping good", row, s.ping === null ? "" : `${s.ping} мс`);
      ping.title = "Шлях до сервера і назад";
    });
  }

  // ─── Итоги ────────────────────────────────────────────────────────────

  private drawResult(room: RoomView, race: NetRace | null, shots: Shots, feats: Feats, online: boolean): void {
    const { result, seats, you, series, next } = room;
    const me = seats[you];
    const ready = me.kind === "human" && me.ready;
    const mine = result?.rows.find((r) => r.seat === you && !r.bot);
    const place = mine ? mine.place : race ? race.sim.placeOf(race.player) : 0;
    const stage = room.start?.stage;
    const word = mine?.dnf ? "Не фінішував" : place === 1 ? "Перемога!" : `${place} місце`;
    setText(this.title, stage ? `Етап ${stage.number}/${stage.of} · ${word}` : word);
    this.root.classList.toggle("won", place === 1 && !mine?.dnf);

    cells(this.left, "line head", FINAL_HEAD, "");
    if (result) result.rows.forEach((r, i) => cells(this.left, r === mine ? "line me" : "line", rowCells(r, i, result.rows[0].time), colorOf(room, race, r)));
    else if (race) for (const r of finalRows(race)) cells(this.left, r.me ? "line me" : "line", r.cells, r.color);

    const pay = result?.mine;
    const paid = pay ? [pay.reward > 0 ? `+${pay.reward} кредитів, усього ${pay.credits}` : "без нагороди", pay.rating ? `рейтинг ${pay.rating.now} (${signed(pay.rating.change)})` : ""].filter(Boolean).join(" · ") : "";
    setText(this.facts, !result ? trackInfo(room.start!.track).name : result.state === "saved" ? `Збережено · ${paid}` : result.state === "saving" ? "Зберігаємо результат…" : "Сервер не зміг записати цей заїзд. Нагороди за нього немає");
    const [myShots, myFeats] = result ? [result.shots, result.feats] : [shots, feats];
    // Коротко на виду, остальное по нажатию: на телефоне рядом ещё таблица кубка.
    const brief = [result ? bestText(result.laps) : "", shotsText(myShots)].filter(Boolean);
    const lines = [...(result ? lapsText(result.laps) : []), ...shotsMore(myShots), ...featsText(myFeats)];
    this.more.root.classList.toggle("off", !result);
    setText(this.brief, brief.join("\n"));
    this.more.list.textContent = "";
    for (const text of lines) el("div", "", this.more.list, text);
    if (series) this.drawSeries(series);

    const over = series !== null && series.done === series.of;
    setText(this.state, !online ? "Зв'язок пропав. Повертаємось…" : result ? afterState(room, next, over) : ridingText(race));
    if (!result) {
      this.setAside(race && race.sim.racers.some((r) => r !== race.player && r.race.finish === null) ? { text: "Дивитися", press: this.actions.watchNext } : null);
      this.setGo("", null);
      return;
    }
    this.setAside(series && !over && me.kind === "human" && me.host ? { text: "Відкласти кубок", press: this.actions.laterCup } : null);
    this.setGo(ready ? "Чекаємо…" : series && !over ? "Наступний етап" : series ? "Новий кубок" : "Реванш", () => this.actions.readyRoom(!ready));
  }

  /** Таблица серии: места на этапах и очки. */
  private drawSeries({ rows, of }: SeriesView): void {
    this.right.classList.remove("off");
    cells(this.right, "line head", ["", "Залік кубка", ...Array.from({ length: of }, (_, i) => `${i + 1}`), "Очки"], "");
    rows.forEach((r, i) => {
      const places = Array.from({ length: of }, (_, s) => (s >= r.places.length ? "–" : r.places[s] === null ? "бот" : String(r.places[s])));
      cells(this.right, r.me ? "line me" : "line", [`${i + 1}`, r.name, ...places, String(r.points)], "");
    });
  }
}

const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "±0");

/** Условия одной строкой. */
export const rulesText = ({ track, cup, bots, level, own }: RoomRules): string =>
  [
    cup ? `${cupDef(cup).name}: ${cupDef(cup).tracks.map((t) => trackInfo(t).name).join(", ")}` : `${trackInfo(track).name} · 3 кола`,
    own ? "власний гараж" : "рівні умови",
    bots ? `боти: ${levelOf(level).name.toLowerCase()}` : "без ботів",
  ].join(" · ");

function cells(parent: HTMLElement, className: string, texts: readonly string[], color?: string): HTMLElement {
  const row = el("div", className, parent);
  if (color !== undefined) {
    const dot = el("i", "dot", row);
    if (color) dot.style.background = color;
  }
  for (const text of texts) el("span", "", row, text);
  return row;
}

const rowCells = ({ name, bot, place, time, best, dnf, points }: ResultRow, i: number, leader: number | null): string[] => [
  String(place),
  bot ? `${name} · бот` : name,
  dnf || time === null ? "DNF" : formatMs(time),
  points !== null && points !== undefined ? `+${pointsText(points)}` : i === 0 || time === null || leader === null ? "" : formatGapMs(time, leader),
  best === null ? "–" : formatMs(best),
];

function colorOf(room: RoomView, race: NetRace | null, row: ResultRow): string {
  const at = room.start?.entrants.findIndex((e) => e.seat === row.seat) ?? -1;
  const team = race?.n === room.start?.n ? race?.teams[at] : undefined;
  return team ? cssColor(team.color) : "";
}

const names = (list: readonly string[]): string => list.join(", ");

/** Одна строка о том, чего ждём в лобби. */
function lobbyState(room: RoomView, online: boolean): string {
  if (!online) return "Зв'язок пропав. Повертаємось…";
  const { seats, you, quick } = room;
  const others = seats.flatMap((s, i) => (s.kind === "human" && i !== you ? [s] : []));
  const lost = others.filter((s) => !s.online).map((s) => s.name);
  if (others.length === 0) return quick ? "Усі розійшлися. Вийди і стань у чергу ще раз." : "Надішли друзям посилання або код. Поїдемо, коли прийде хоча б один і всі натиснуть «Готовий».";
  if (lost.length > 0) return `Немає зв'язку: ${names(lost)}. ${room.series ? "Місце чекає, без нього поїде бот." : "Місце ще чекає."}`;
  const waiting = others.filter((s) => !s.ready).map((s) => s.name);
  return waiting.length === 0 ? "Усі вже чекають на тебе." : `Чекаємо, поки натиснуть «Готовий»: ${names(waiting)}.`;
}

/** Строка под итогами: что будет дальше. */
function afterState(room: RoomView, next: number | null, over: boolean): string {
  const { series, seats, you } = room;
  const others = seats.flatMap((s, i) => (s.kind === "human" && i !== you ? [s] : []));
  if (over && series) {
    const [first, second] = series.rows;
    const tie = first && second && first.points === second.points ? ` Очок порівну, вище той, хто кращий на останньому етапі.` : "";
    return `Кубок завершено: ${first.name} на першому місці, ${pointsText(first.points)}.${tie}`;
  }
  if (series) return next === null ? "Кубок збережено. Наступний етап, коли всі готові." : `Наступний етап за ${next} с або коли всі готові.`;
  if (others.length === 0) return room.quick ? "Суперники вийшли." : "Друзі вийшли, але посилання ще діє.";
  const ready = others.filter((s) => s.ready).map((s) => s.name);
  return ready.length > 0 ? `Хочуть реванш: ${names(ready)}.` : "";
}

const ridingText = (race: NetRace | null): string => {
  const riding = race?.sim.racers.flatMap((r, i) => (r !== race.player && r.race.finish === null ? [race.teams[i].name] : [])) ?? [];
  return riding.length > 0 ? `Ще їдуть: ${names(riding)}. Час уже зафіксовано.` : "Рахуємо місця…";
};
