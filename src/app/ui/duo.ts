import { levelOf } from "../../game/content/rivals";
import { trackInfo } from "../../game/content/tracks";
import type { Shots } from "../../game/shots";
import type { DuoRoom } from "../../online/duo";
import type { Duo } from "../online/duo";
import { inviteLink } from "../online/invite";
import type { NetRace } from "../online/netRace";
import { button, el, setText } from "./dom";
import { cssColor, formatGap, formatTime } from "./format";
import { LinkRow } from "./share";
import { shotsText } from "./words";

/** Столько секунд после финиша кнопка не нажимается: палец ещё лежит на руле. */
const GUARD_SECONDS = 0.7;

export interface DuoActions {
  leaveDuo(): void;
  readyDuo(on: boolean): void;
  copied(done: boolean): void;
}

/** Комната на двоих: кто пришёл, кто готов, ссылка для друга. После заезда здесь же итоги. */
export class DuoSheet {
  private readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly facts: HTMLElement;
  private readonly final: HTMLElement;
  private readonly seats: HTMLElement;
  private readonly state: HTMLElement;
  private readonly link: LinkRow;
  private readonly go: HTMLButtonElement;
  private readonly buttons: HTMLButtonElement[];
  private readonly actions: DuoActions;
  private shownFor = 0;
  private drawn = "";
  private isReady = false;

  constructor(parent: HTMLElement, actions: DuoActions) {
    this.actions = actions;
    this.root = el("div", "sheet results duo-sheet", parent);
    const card = el("div", "panel", this.root);
    this.title = el("div", "headline", card);
    this.facts = el("div", "text", card);
    this.final = el("div", "final", card);
    this.seats = el("div", "final lines", card);
    this.state = el("div", "text state", card);
    this.link = new LinkRow(card, actions.copied);
    const row = el("div", "row", card);
    const leave = button("second small", row, "До меню", () => this.press(actions.leaveDuo));
    this.go = button("go", row, "", () => this.press(() => actions.readyDuo(!this.isReady)));
    this.buttons = [leave, this.go];
  }

  get open(): boolean {
    return this.shownFor > 0;
  }

  private press(what: () => void): void {
    if (this.shownFor >= GUARD_SECONDS) what();
  }

  /** Enter: готов или реванш. Второе нажатие готовность не снимает. */
  confirm(): void {
    if (!this.isReady) this.press(() => this.actions.readyDuo(true));
  }

  /** racing — на экране заезд, а не меню. */
  frame(duo: Duo, shots: Shots, frameSeconds: number, visible: boolean, racing: boolean): void {
    const { room, race } = duo;
    const done = racing && race !== null && race.finished;
    const on = visible && room !== null && room.phase !== "loading" && (done || !racing || room.phase === "lobby");
    this.shownFor = on ? this.shownFor + frameSeconds : 0;
    this.root.classList.toggle("on", on);
    for (const b of this.buttons) b.disabled = this.shownFor < GUARD_SECONDS || (b === this.go && !duo.online);
    if (!on || !room) return;
    const rows = done ? finalRows(race) : [];
    const shot = done ? shotsText(race.player.fighter.loadout.front.kind, shots) : "";
    const key = JSON.stringify([room, rows, shot, duo.online]);
    if (key === this.drawn) return;
    this.drawn = key;

    const me = room.seats[room.you];
    this.isReady = me?.ready === true;
    const place = done ? race.sim.placeOf(race.player) : 0;
    setText(this.title, !done ? "Гонка вдвох" : place === 1 ? "Перемога!" : `${place} місце`);
    this.root.classList.toggle("won", place === 1);
    setText(this.facts, shot || `${trackInfo(room.track).name} · 3 кола · ви двоє і два боти: ${levelOf(room.level).name.toLowerCase()}`);
    this.final.classList.toggle("off", !done);
    this.seats.classList.toggle("off", done);
    this.final.textContent = this.seats.textContent = "";
    if (done) {
      cells(this.final, "line head", ["", "", "Час", "Краще коло"], "");
      for (const r of rows) cells(this.final, r.me ? "line me" : "line", r.cells, r.color);
    } else {
      room.seats.forEach((seat, i) => {
        const word = !seat ? "" : !seat.online ? "немає зв'язку" : seat.ready ? "готовий" : "чекаємо";
        const name = !seat ? "Чекаємо на друга" : i === room.you ? `${seat.name} (ти)` : seat.name;
        cells(this.seats, i === room.you ? "line me" : "line", [`${i + 1}`, name, word]);
      });
    }
    setText(this.state, stateOf(room, duo.online, done ? race : null));
    const alone = room.seats.some((s) => s === null);
    this.link.set(alone ? inviteLink({ kind: "room", id: room.code }) : null);
    setText(this.go, this.isReady ? "Чекаємо…" : done ? "Реванш" : "Готовий");
  }
}

interface FinalRow {
  me: boolean;
  color: string;
  cells: string[];
}

function finalRows({ sim, teams, player }: NetRace): FinalRow[] {
  const leader = sim.order[0].race.finish ?? 0;
  return sim.order.map((racer, i) => {
    const { finish, best } = racer.race;
    const team = teams[sim.racers.indexOf(racer)];
    return {
      me: racer === player,
      color: cssColor(team.color),
      cells: [
        finish === null ? "–" : `${i + 1}`,
        team.name,
        finish === null ? "ще їде" : i === 0 ? formatTime(finish) : formatGap(finish - leader),
        best === null ? "–" : formatTime(best),
      ],
    };
  });
}

function cells(parent: HTMLElement, className: string, texts: readonly string[], color?: string): void {
  const row = el("div", className, parent);
  if (color !== undefined) {
    const dot = el("i", "dot", row);
    if (color) dot.style.background = color;
  }
  for (const text of texts) el("span", "", row, text);
}

/** Одна строка о том, чего ждём. */
function stateOf(room: DuoRoom, online: boolean, race: NetRace | null): string {
  if (!online) return "Зв'язок пропав. Повертаємось…";
  const me = room.seats[room.you];
  const at = 1 - room.you;
  const other = room.seats[at];
  if (!other) return "Надішли другу посилання. Поїдемо, коли обидва натиснуть «Готовий».";
  if (!other.online) return `${other.name}: немає зв'язку. Місце ще чекає.`;
  if (race && race.sim.racers[at].race.finish === null) return `${other.name} ще їде.`;
  if (me?.ready) return `Чекаємо, поки натисне ${other.name}.`;
  if (other.ready) return `${other.name} уже чекає на тебе.`;
  return "Поїдемо, коли обидва натиснуть кнопку.";
}
