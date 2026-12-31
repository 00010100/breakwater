import { CARS, carOf } from "../../game/content/cars";
import { cupDef } from "../../game/content/cups";
import { levelOf } from "../../game/content/rivals";
import { type TrackId, trackInfo, TRACKS } from "../../game/content/tracks";
import type { ArchiveLine, Leaderboard, RaceDetails, RaceFilter, RaceLine, RaceMode, RacePage, SeriesLine } from "../../online/protocol";
import { refusalText } from "../online/api";
import { button, Choice, el } from "./dom";
import { dateText, formatGapMs, formatMs, pointsText } from "./format";
import { bestText, featsText, lapsText, shotsMore, shotsText } from "./words";

/** Откуда берутся записи: всё это хранит сервер. */
export interface Records {
  races(filter: RaceFilter, before: string | null): Promise<RacePage>;
  race(id: string): Promise<RaceDetails>;
  series(): Promise<SeriesLine[]>;
  /** null — рейтинг сезона. */
  board(track: TrackId | null): Promise<Leaderboard>;
  archives(): Promise<ArchiveLine[]>;
}

export interface RecordActions {
  closeRecords(): void;
  resumeSeries(id: string): void;
}

export type RecordsTab = "races" | "series" | "rating" | "laps" | "archive";
const TABS: readonly { id: RecordsTab; name: string }[] = [
  { id: "races", name: "Гонки" },
  { id: "series", name: "Онлайн-кубки" },
  { id: "rating", name: "Рейтинг" },
  { id: "laps", name: "Кола" },
  { id: "archive", name: "Архів" },
];
const MODE_NAME: Record<RaceMode, string> = { race: "З ботами", cup: "Кубок", room: "Кімната", quick: "Швидка гра", "room-cup": "Онлайн-кубок" };
const ALL = "all";
type Pick = { id: string; name: string };
const MODES: readonly Pick[] = [{ id: ALL, name: "Усі" }, ...Object.entries(MODE_NAME).map(([id, name]) => ({ id, name }))];
const PLACES: readonly Pick[] = TRACKS.map(({ id, name }) => ({ id, name }));

/** История гонок, рейтинг, лучшие круги, сетевые кубки и архив. Всё читается с сервера. */
export class RecordsSheet {
  private readonly root: HTMLElement;
  private readonly card: HTMLElement;
  private readonly records: Records;
  private readonly actions: RecordActions;
  private tab: RecordsTab = "races";
  private mode = ALL;
  private track: string = ALL;
  private car: string = ALL;
  private lapTrack: TrackId = TRACKS[0].id;
  private rows: RaceLine[] = [];
  private next: string | null = null;
  /** Номер последней просьбы: опоздавший ответ на прежнюю вкладку не рисуем. */
  private asked = 0;
  private shown = false;
  /** Открыты подробности гонки: назад — к списку. */
  private deep = false;

  constructor(parent: HTMLElement, records: Records, actions: RecordActions) {
    this.records = records;
    this.actions = actions;
    this.root = el("div", "sheet cup-sheet records-sheet", parent);
    this.card = el("div", "panel", this.root);
  }

  get open(): boolean {
    return this.shown;
  }

  show(tab: RecordsTab): void {
    this.shown = true;
    this.root.classList.add("on");
    this.pick(tab);
  }

  hide(): void {
    this.shown = false;
    this.asked += 1;
    this.root.classList.remove("on");
    this.card.textContent = "";
  }

  /** «Назад» и Escape. */
  close(): void {
    if (this.deep) return this.pick(this.tab);
    this.hide();
    this.actions.closeRecords();
  }

  private pick(tab: RecordsTab): void {
    this.tab = tab;
    this.deep = false;
    const list = this.frame();
    if (tab === "races") {
      this.rows = [];
      this.next = null;
      return this.ask(list, () => this.records.races(this.filter, null), (page) => this.drawRaces(list, page));
    }
    if (tab === "series") return this.ask(list, this.records.series, (lines) => this.drawSeries(list, lines));
    if (tab === "archive") return this.ask(list, this.records.archives, (lines) => this.drawArchive(list, lines));
    const track = tab === "laps" ? this.lapTrack : null;
    this.ask(list, () => this.records.board(track), (board) => this.drawBoard(list, board, track !== null));
  }

  private get filter(): RaceFilter {
    const of = (v: string) => (v === ALL ? undefined : v);
    return JSON.parse(JSON.stringify({ mode: of(this.mode), track: of(this.track), car: of(this.car) })) as RaceFilter;
  }

  /** Шапка, вкладки, фильтры и пустой список. */
  private frame(): HTMLElement {
    const { card, tab } = this;
    card.textContent = "";
    const head = el("div", "cup-head", card);
    el("div", "headline", head, TABS.find((t) => t.id === tab)!.name);
    new Choice(head, "Розділ", TABS, (id) => this.pick(id)).sync(tab);
    const filters = el("div", "filters", card);
    const choose = (label: string, options: readonly Pick[], now: string, set: (id: string) => void) =>
      new Choice(filters, label, options, (id) => {
        set(id);
        this.pick(this.tab);
      }).sync(now);
    if (tab === "races") {
      choose("Режим", MODES, this.mode, (id) => (this.mode = id));
      choose("Траса", [{ id: ALL, name: "Усі траси" }, ...PLACES], this.track, (id) => (this.track = id));
      choose("Авто", [{ id: ALL, name: "Усі авто" }, ...CARS.map(({ id, name }) => ({ id, name }))], this.car, (id) => (this.car = id));
    }
    if (tab === "laps") choose("Траса", PLACES, this.lapTrack, (id) => (this.lapTrack = id));
    const list = el("div", "records", card);
    const row = el("div", "row", card);
    button("second", row, "Назад", () => this.close());
    return list;
  }

  private ask<T>(list: HTMLElement, load: () => Promise<T>, draw: (answer: T) => void): void {
    const mine = ++this.asked;
    list.textContent = "";
    el("div", "text", list, "Завантажуємо…");
    load().then(
      (answer) => {
        if (mine !== this.asked) return;
        list.textContent = "";
        draw(answer);
      },
      (error: unknown) => {
        if (mine !== this.asked) return;
        list.textContent = "";
        el("div", "text", list, refusalText(error));
        button("second small", list, "Спробувати ще", () => this.ask(list, load, draw));
      },
    );
  }

  // ─── Гонки ────────────────────────────────────────────────────────────

  private drawRaces(list: HTMLElement, { rows, next }: RacePage): void {
    this.rows.push(...rows);
    this.next = next;
    list.textContent = "";
    for (const r of this.rows) {
      const row = button("record", list, "", () => this.openRace(r.id));
      const mode = r.stage ? `${cupDef(r.stage.cup).name} ${r.stage.number}/3` : MODE_NAME[r.mode];
      for (const text of [dateText(r.at), trackInfo(r.track).name, mode]) el("span", "", row, text);
      const pay = [r.reward > 0 ? `+${r.reward}` : "", r.rating === null ? "" : `рейтинг ${r.rating >= 0 ? "+" : "−"}${Math.abs(r.rating)}`, r.people.join(", ")];
      el("em", "", row, pay.filter(Boolean).join(" · "));
      el("b", "", row, r.dnf || r.time === null ? "DNF" : `${r.place} місце · ${formatMs(r.time)}`);
    }
    if (this.rows.length === 0) el("div", "text", list, "Таких гонок ще немає. Сюди потрапляють заїзди, які підтвердив сервер.");
    if (this.next) {
      const more = button("second small", list, "Показати давніші", () => {
        more.disabled = true;
        this.records.races(this.filter, this.next).then(
          (page) => this.shown && !this.deep && this.drawRaces(list, page),
          () => (more.disabled = false),
        );
      });
    }
  }

  private openRace(id: string): void {
    this.deep = true;
    const list = this.frame();
    this.card.querySelector(".filters")?.remove();
    this.ask(list, () => this.records.race(id), (race) => this.drawRace(list, race));
  }

  private drawRace(list: HTMLElement, r: RaceDetails): void {
    const mode = r.stage ? `${cupDef(r.stage.cup).name}, етап ${r.stage.number}` : MODE_NAME[r.mode];
    el("div", "text", list, [dateText(r.at), trackInfo(r.track).name, mode, `боти: ${levelOf(r.level).name.toLowerCase()}`, r.old ? "попередня версія правил" : ""].filter(Boolean).join(" · "));
    const table = el("div", "final lines", list);
    const line = (className: string, texts: readonly string[]) => {
      const row = el("div", className, table);
      for (const text of texts) el("span", "", row, text);
    };
    line("line head", ["", "", "Час", "Відрив", "Коло"]);
    const leader = r.table[0]?.time ?? null;
    for (const p of r.table) {
      const car = CARS.some((c) => c.id === p.car) ? ` · ${carOf(p.car).name}` : "";
      const gap = p.time === null || leader === null || p.place === 1 ? "" : formatGapMs(p.time, leader);
      line(p.me ? "line me" : "line", [String(p.place), `${p.name}${p.bot ? " · бот" : car}`, p.time === null ? "DNF" : formatMs(p.time), gap, p.best === null ? "–" : formatMs(p.best)]);
    }
    const shots = r.shots ? [shotsText(r.shots), ...shotsMore(r.shots)] : [];
    for (const text of [bestText(r.laps), ...lapsText(r.laps), ...shots, ...(r.feats ? featsText(r.feats) : [])].filter(Boolean)) el("div", "text", list, text);
  }

  // ─── Сетевые кубки ────────────────────────────────────────────────────

  private drawSeries(list: HTMLElement, lines: readonly SeriesLine[]): void {
    for (const s of lines) {
      const place = s.rows.findIndex((r) => r.me) + 1;
      const row = button("record", list, "", () => !s.over && this.actions.resumeSeries(s.id));
      row.disabled = s.over;
      for (const text of [dateText(s.at), cupDef(s.cup).name, s.over ? "Завершено" : `Етап ${s.done + 1}/${s.of}`]) el("span", "", row, text);
      el("em", "", row, s.over ? s.rows.filter((r) => !r.me && !r.bot).map((r) => r.name).join(", ") : "Продовжити");
      el("b", "", row, `${place} місце · ${pointsText(s.rows[place - 1]?.points ?? 0)}`);
    }
    if (lines.length === 0) el("div", "text", list, "Онлайн-кубків ще не було. Створи кімнату і вибери формат «Кубок».");
  }

  // ─── Таблицы ──────────────────────────────────────────────────────────

  private drawBoard(list: HTMLElement, { rows, mine }: Leaderboard, laps: boolean): void {
    const table = el("div", "final lines board-lines", list);
    for (const r of [...rows, ...(mine ? [mine] : [])]) {
      const row = el("div", r.me ? "line me" : "line", table);
      const note = laps ? (CARS.some((c) => c.id === r.note) ? carOf(r.note).name : "") : `гонок: ${r.note}`;
      for (const text of [String(r.place), r.name, note, laps ? formatMs(r.value) : String(r.value)]) el("span", "", row, text);
    }
    if (rows.length > 0) return;
    el("div", "text", list, laps ? "На цій трасі ще ніхто не проїхав залікового кола на нинішніх правилах." : "Рейтинг рахується у швидкій грі, коли їдуть четверо людей без ботів.");
  }

  private drawArchive(list: HTMLElement, lines: readonly ArchiveLine[]): void {
    el("div", "text", list, "Прогрес із браузера, збережений на пам'ять. Сервер його не перевіряв, тому нагород і рейтингу він не дає.");
    for (const a of lines) {
      const row = el("div", "record", list);
      const best = Object.entries(a.best).map(([track, time]) => `${trackInfo(track).name} ${formatMs(time! * 1000)}`);
      for (const text of [dateText(a.at), "Локально", `${a.credits} кр.`]) el("span", "", row, text);
      el("em", "", row, best.join(" · "));
      el("b", "", row, `гонок ${a.races}, кубків ${a.cups}`);
    }
  }
}
