import { type CarId, CARS, carOf } from "../../game/content/cars";
import { assignPaints, LIVERIES } from "../../game/content/paints";
import { type LevelId, LEVELS, levelOf, PLAYER, RIVALS } from "../../game/content/rivals";
import { trackInfo } from "../../game/content/tracks";
import { CUPS, type CupId, cupDef } from "../../game/content/cups";
import { bestCup, carOfCup, CUP_POINTS, type CupRecord, type CupRow, type CupState, placeIn, pointsIn, retireCounts, rowsOf, type Tie, tieOf, timeOf } from "../../game/cup";
import type { Profile } from "../profile";
import { button, Choice, el, icon, setText } from "./dom";
import { cssColor, dateText, formatTime, pointsText } from "./format";
import { ICONS } from "./icons";

export interface CupActions {
  /** Игрок закрыл итоги: больше они сами не откроются. */
  seen(id: string): void;
  /** Экран кубка закрыт: из заезда — в меню, из меню — просто назад. */
  closed(): void;
  newCup(): void;
}

/** Награда за третий этап: её дают отдельно от приза за кубок. */
export interface StagePay {
  reward: number | null;
  news: string;
}

type View =
  | { kind: "final"; record: CupRecord; stages: boolean; back: boolean; pay: StagePay | null }
  | { kind: "table"; stages: boolean }
  | { kind: "history" };

const RULE_BASE = `Очки за місце: ${CUP_POINTS.join("–")}. За рівності вище той, хто кращий на останньому етапі`;
const RULE = `${RULE_BASE}. Закінчиш етап достроково: 4 місце`;
const PAGE = 4;
/** Столько после финиша кнопки не нажимаются: палец ещё лежит на руле. */
const GUARD_MS = 700;
/** «Різні авто» и «не сохранилось» в фильтре машин. */
const MIXED = "mixed";
const ALL = "all";
const BY = ["", "першим", "другим", "третім", "четвертим"];
const TEAMS: readonly string[] = [PLAYER.id, ...RIVALS.map((r) => r.id)];

const carText = (cup: Pick<CupState, "stages">): string => {
  const car = carOfCup(cup);
  if (car) return carOf(car).name;
  return cup.stages.some((s) => s.car === null) ? "Авто невідоме" : "Різні авто";
};

/** «По 12 очок. Баклан виграв останній етап, ти фінішував другим». */
export function tieText({ points, above, below, places }: Tie, nameOf: (id: string) => string): string {
  const you = (id: string, first: boolean) => (id !== PLAYER.id ? nameOf(id) : first ? "Ти" : "ти");
  const [a, b] = places;
  const each = `По ${pointsText(points)}.`;
  if (a === 1) return `${each} ${you(above, true)} виграв останній етап, ${you(below, false)} фінішував ${BY[b]}`;
  return `${each} На останньому етапі ${you(above, false)} фінішував ${BY[a]}, ${you(below, false)} ${BY[b]}`;
}

/** Итоги кубка, таблица начатой серии и история. Открывается поверх меню или последней гонки. */
export class CupSheet {
  private readonly root: HTMLElement;
  private readonly card: HTMLElement;
  private readonly profile: () => Profile;
  private readonly actions: CupActions;
  /** Прогресс ведёт сервер, а не браузер. */
  private readonly online: () => boolean;
  private view: View | null = null;
  private page = 0;
  private level: LevelId | typeof ALL = ALL;
  private pack: CupId | typeof ALL = ALL;
  private car: CarId | typeof ALL | typeof MIXED = ALL;
  private shownAt = 0;

  constructor(parent: HTMLElement, profile: () => Profile, online: () => boolean, actions: CupActions) {
    this.profile = profile;
    this.online = online;
    this.actions = actions;
    this.root = el("div", "sheet cup-sheet", parent);
    this.card = el("div", "panel", this.root);
  }

  get open(): boolean {
    return this.view !== null;
  }

  /** Итоги законченного кубка. pay — награда за этап, если он только что закончился. */
  final(record: CupRecord, pay: StagePay | null = null): void {
    this.go({ kind: "final", record, stages: false, back: false, pay });
  }

  table(): void {
    this.go({ kind: "table", stages: false });
  }

  history(): void {
    this.page = 0;
    this.go({ kind: "history" });
  }

  /** Убрать без последствий: игрок ушёл на другой экран. */
  hide(): void {
    this.view = null;
    this.root.classList.remove("on");
    this.card.textContent = "";
  }

  /** Кнопка «Назад» и Escape. */
  close(): void {
    const { view } = this;
    if (!view || this.guarded) return;
    if (view.kind !== "history" && view.stages) return this.go({ ...view, stages: false });
    if (view.kind === "final") {
      this.actions.seen(view.record.id);
      if (view.back) return this.go({ kind: "history" });
    }
    this.hide();
    this.actions.closed();
  }

  /** Профиль сменился: нарисовать заново. */
  sync(): void {
    const { view } = this;
    if (view?.kind === "final") view.record = this.profile().cupOf(view.record.id) ?? view.record;
    if (view) this.draw(view);
  }

  private get guarded(): boolean {
    return performance.now() - this.shownAt < GUARD_MS;
  }

  private go(view: View): void {
    if (!this.view && view.kind === "final" && view.pay) this.shownAt = performance.now();
    this.view = view;
    this.draw(view);
  }

  private draw(view: View): void {
    this.root.classList.add("on");
    this.card.textContent = "";
    this.card.className = `panel ${view.kind}`;
    if (view.kind === "history") this.drawHistory();
    else if (view.stages) this.drawStages(view.kind === "final" ? view.record : this.profile().run);
    else if (view.kind === "final") this.drawFinal(view);
    else this.drawTable();
  }

  // ─── Итоги ────────────────────────────────────────────────────────────

  private drawFinal(view: Extract<View, { kind: "final" }>): void {
    const { card } = this;
    const { record, pay } = view;
    const rows = rowsOf(record, TEAMS);
    const place = placeIn(record, PLAYER.id);
    const head = this.head("Підсумки кубка", this.about(record));
    if (!record.seen && !pay) el("b", "mark fresh", head, "Новий результат");
    if (record.restored) el("b", "mark", head, "Відновлено");

    const body = el("div", "columns", card);
    this.podium(body, record);
    const mine = el("div", place === 1 ? "mine won" : "mine", body);
    el("b", "", mine, String(place));
    el("span", "", mine, "місце");
    el("em", "", mine, pointsText(pointsIn(record, PLAYER.id)));
    this.grid(body, record, rows);

    const tie = tieOf(rows, PLAYER.id);
    if (tie) el("div", "text tie", card, tieText(tie, (id) => record.names[id] ?? id));

    const prize = el("div", "prize", card);
    icon(ICONS.cup, prize);
    el("span", "", prize, this.prizeText(record));
    if (pay) el("span", "news", prize, [pay.reward === null ? "" : `За етап +${pay.reward}`, pay.news].filter(Boolean).join(" · "));

    this.foot([
      [view.back ? "До історії" : "До меню", () => this.close()],
      ["Деталі етапів", () => this.go({ ...view, stages: true })],
    ], view.back ? null : ["Новий кубок", () => this.again(record)]);
  }

  private again(record: CupRecord): void {
    if (this.guarded) return;
    this.actions.seen(record.id);
    this.hide();
    this.actions.newCup();
  }

  private prizeText({ prize, cup }: CupRecord): string {
    if (this.profile().free) return "Тренування: без призів і рекордів";
    const livery = LIVERIES.find((l) => l.cup === cup)!;
    const name = `ліврея «${livery.name}»`;
    if (prize === "granted") return `Приз за кубок: ${name}. Видано, чекає в гаражі`;
    if (prize === "owned") return `Приз за кубок: ${name}. Вона в тебе вже є`;
    return this.profile().data.liveries.includes(livery.id) ? "Приз за кубок дають лише за 1 місце" : `Приз за 1 місце: ${name}. Цього разу без призу`;
  }

  private podium(parent: HTMLElement, { order, names }: CupRecord): void {
    const root = el("div", "podium", parent);
    for (const at of [1, 0, 2]) {
      const step = el("div", `stand p${at + 1}`, root);
      el("span", "", step, names[order[at]] ?? order[at]);
      const block = el("b", "", step, String(at + 1));
      block.style.background = this.color(order[at]);
    }
  }

  /** Таблица серии: место и очки на каждом этапе. */
  private grid(parent: HTMLElement, cup: CupState, rows: readonly CupRow[]): void {
    const root = el("div", "grid", parent);
    const line = (className: string, cells: readonly string[], color?: string) => {
      const row = el("div", className, root);
      cells.forEach((text, i) => {
        if (i === 1) {
          const dot = el("i", "dot", row);
          if (color) dot.style.background = color;
        }
        el("span", "", row, text);
      });
    };
    const { tracks } = cupDef(cup.cup);
    line("line head", ["", "місце / очки", ...tracks.map((id) => trackInfo(id).name), "Очки"]);
    rows.forEach(({ id, places, points }, i) => {
      const cells = tracks.map((_, s) => (places[s] ? `${places[s]} / ${CUP_POINTS[places[s] - 1]}` : "–"));
      line(id === PLAYER.id ? "line me" : "line", [String(i + 1), cup.names[id] ?? id, ...cells, String(points)], this.color(id));
    });
  }

  /** Каждая гонка серии: кто каким приехал и за сколько. */
  private drawStages(cup: CupState | null): void {
    if (!cup) return;
    this.head("Деталі етапів", "ended" in cup ? this.about(cup as CupRecord) : levelOf(cup.level).name);
    const body = el("div", "columns stages", this.card);
    cupDef(cup.cup).tracks.forEach((track, i) => {
      const root = el("div", "stage", body);
      el("div", "title", root, `${i + 1}. ${trackInfo(track).name}`);
      const stage = cup.stages[i];
      if (!stage) return void el("div", "text", root, "Ще попереду");
      stage.order.forEach((id, at) => {
        const row = el("div", id === PLAYER.id ? "line me" : "line", root);
        const time = timeOf(stage, id);
        const dot = el("i", "dot", row);
        dot.style.background = this.color(id);
        for (const text of [String(at + 1), cup.names[id] ?? id, time === undefined ? "–" : time === null ? "DNF" : formatTime(time), `+${CUP_POINTS[at]}`]) el("span", "", row, text);
      });
      el("div", "text", root, stage.car ? `Авто: ${carOf(stage.car).name}` : "Час і авто не збереглися");
    });
    this.foot([["Назад", () => this.close()]]);
  }

  // ─── Начатая серия ────────────────────────────────────────────────────

  private drawTable(): void {
    const cup = this.profile().run;
    if (!cup) return this.hide();
    const { name, tracks } = cupDef(cup.cup);
    this.head(`${name}: пройдено ${cup.stages.length}/${tracks.length}`, levelOf(cup.level).name);
    this.grid(this.card, cup, this.profile().cupRows);
    el("div", "text", this.card, retireCounts(cup) ? RULE : `${RULE_BASE}.`);
    this.foot([["Назад", () => this.close()], ["Деталі етапів", () => this.go({ kind: "table", stages: true })]]);
  }

  // ─── История ──────────────────────────────────────────────────────────

  private drawHistory(): void {
    const { card } = this;
    const profile = this.profile();
    const { cups, cupsDone, cupsWon, podiums } = profile.data;
    const head = this.head("Історія кубків", "");
    el("b", "mark", head, profile.free ? "Тренування" : this.online() ? "На сервері" : "На цьому пристрої");
    const pack = this.pack === ALL ? profile.data.pack : this.pack;
    const level = this.level === ALL ? (cups[0]?.level ?? profile.data.level) : this.level;
    const best = bestCup(cups, PLAYER.id, level, pack);
    const totals = el("div", "totals", card);
    const total = (text: string, value: string) => {
      const node = el("span", "", totals, `${text} `);
      el("b", "", node, value);
    };
    total("Кубків", String(cupsDone));
    total("Перемог", String(cupsWon));
    total("Подіумів", String(podiums));
    total(`Найкращий у «${cupDef(pack).name}», ${levelOf(level).name.toLowerCase()}`, best ? `${placeIn(best, PLAYER.id)} місце, ${pointsText(pointsIn(best, PLAYER.id))}` : "ще немає");

    const filters = el("div", "filters", card);
    const pick = <T extends string>(label: string, options: readonly { id: T; name: string }[], now: T, set: (id: T) => void) => {
      new Choice(filters, label, options, (id) => {
        set(id);
        this.page = 0;
        this.go({ kind: "history" });
      }).sync(now);
    };
    if (CUPS.length > 1) pick<CupId | typeof ALL>("Кубок", [{ id: ALL, name: "Усі кубки" }, ...CUPS.map(({ id, name }) => ({ id, name }))], this.pack, (id) => (this.pack = id));
    pick<LevelId | typeof ALL>("Складність", [{ id: ALL, name: "Усі рівні" }, ...LEVELS], this.level, (id) => (this.level = id));
    pick<string>("Авто", [{ id: ALL, name: "Усі авто" }, ...CARS.map(({ id, name }) => ({ id, name })), { id: MIXED, name: "Різні" }], this.car, (id) => (this.car = id));

    const found = cups.filter((r) => (this.pack === ALL || r.cup === this.pack) && (this.level === ALL || r.level === this.level) && (this.car === ALL || (carOfCup(r) ?? MIXED) === this.car));
    const pages = Math.max(1, Math.ceil(found.length / PAGE));
    this.page = Math.min(this.page, pages - 1);
    const list = el("div", "records", card);
    for (const r of found.slice(this.page * PAGE, (this.page + 1) * PAGE)) {
      const row = button("record", list, "", () => this.go({ kind: "final", record: r, stages: false, back: true, pay: null }));
      const place = placeIn(r, PLAYER.id);
      for (const text of [dateText(r.ended), cupDef(r.cup).name, levelOf(r.level).name, carText(r)]) el("span", "", row, text);
      // Единственный кубок на своём уровне сравнивать не с чем.
      const rivals = cups.filter((c) => c.cup === r.cup && c.level === r.level && c.rules === r.rules);
      const tag = [r === cups[0] ? "Останній" : "", rivals.length > 1 && r === bestCup(rivals, PLAYER.id, r.level, r.cup, r.rules) ? "Найкращий" : ""].filter(Boolean).join(" · ");
      el("em", "", row, tag || (r.restored ? "Відновлено" : ""));
      el("b", "", row, `${place} місце · ${pointsText(pointsIn(r, PLAYER.id))}`);
    }
    if (found.length === 0) {
      const old = cupsWon > 0 ? `Раніше виграно кубків: ${cupsWon}. Етапи тих кубків не збереглися. ` : "";
      el("div", "text", list, cups.length > 0 ? "Таких кубків ще немає" : `${old}Історія зберігатиметься з наступного кубка`);
    }

    const row = this.foot([["Назад", () => this.close()]]);
    const turn = (by: number, svg: string, label: string) => {
      const node = button("step", row, "", () => {
        this.page += by;
        this.go({ kind: "history" });
      });
      node.setAttribute("aria-label", label);
      node.disabled = this.page + by < 0 || this.page + by >= pages;
      icon(svg, node);
    };
    if (pages === 1) return;
    turn(-1, ICONS.back, "Новіші");
    el("span", "page", row, `${this.page + 1}/${pages}`);
    turn(1, ICONS.next, "Давніші");
  }

  // ─── Общее ────────────────────────────────────────────────────────────

  private head(title: string, about: string): HTMLElement {
    const head = el("div", "cup-head", this.card);
    el("div", "headline", head, title);
    if (about) el("span", "text", head, about);
    return head;
  }

  private about(record: CupRecord): string {
    return [cupDef(record.cup).name, dateText(record.ended), levelOf(record.level).name, carText(record)].join(" · ");
  }

  private foot(plain: readonly (readonly [string, () => void])[], main: readonly [string, () => void] | null = null): HTMLElement {
    const row = el("div", "row", this.card);
    for (const [text, press] of plain) button("second", row, text, press);
    if (main) setText(button("go", row, "", main[1]), main[0]);
    return row;
  }

  private color(id: string): string {
    const teams = assignPaints([PLAYER, ...RIVALS], this.profile().data.paint);
    return cssColor(teams.find((t) => t.id === id)?.color ?? 0x888888);
  }
}
