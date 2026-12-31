import type { CarId } from "../../game/content/cars";
import type { LiveryId, PaintId } from "../../game/content/paints";
import type { LevelId } from "../../game/content/rivals";
import type { PartId } from "../../game/content/upgrades";
import type { ModuleId } from "../../game/content/weapons";
import type { Challenge } from "../../online/protocol";
import type { Profile } from "../profile";
import type { Place } from "../session";
import type { TrackShelf } from "../tracks";
import { el } from "./dom";
import { GarageDeck, type GarageTab } from "./garage";
import { HomeDeck, type Mode } from "./home";
import type { OnlineActions, OnlineView } from "./onlinePane";

export interface MenuActions extends OnlineActions {
  race(): void;
  garage(): void;
  home(): void;
  settings(): void;
  chooseMode(mode: Mode): void;
  stepTrack(by: number): void;
  /** Соседний кубок. Начатая серия в этом остаётся ждать. */
  stepPack(by: number): void;
  chooseLevel(level: LevelId): void;
  dropCup(): void;
  cupHistory(): void;
  /** Таблица начатого кубка. */
  cupTable(): void;
  /** Закрыть вызов друга и ездить дальше самому. */
  closeDuel(): void;
  tab(tab: GarageTab): void;
  /** Показать модуль и поставить его, если он открыт. */
  pickModule(id: ModuleId): void;
  /** Улучшить модуль, а закрытый дробовик купить. */
  upgradeModule(id: ModuleId): void;
  toggleAlt(id: ModuleId): void;
  stepCar(by: number): void;
  buyCar(): void;
  upgradePart(id: PartId): void;
  choosePaint(paint: PaintId): void;
  chooseLivery(id: LiveryId): void;
}

/** Главный экран и гараж поверх трёхмерной машины. */
export class Menu {
  private readonly screens: Record<"home" | "garage", HTMLElement>;
  private readonly home: HomeDeck;
  readonly garage: GarageDeck;

  constructor(parent: HTMLElement, laps: number, shelf: TrackShelf, actions: MenuActions) {
    const home = el("div", "screen home", parent);
    const brand = el("div", "brand", home);
    el("div", "logo", brand, "BREAKWATER");
    el("div", "motto", brand, "Портові перегони");
    this.home = new HomeDeck(home, laps, shelf, actions);
    const garage = el("div", "screen garage", parent);
    this.garage = new GarageDeck(garage, actions);
    this.screens = { home, garage };
  }

  show(place: Place): void {
    this.screens.home.classList.toggle("on", place === "home");
    this.screens.garage.classList.toggle("on", place === "garage");
  }

  sync(profile: Profile, viewed: CarId, mode: Mode, challenge: Challenge | null, net: OnlineView): void {
    this.home.sync(profile, mode, challenge, net);
    this.garage.sync(profile, viewed, mode, challenge);
  }

  /** Сколько пикселей справа и снизу закрывает панель: машина встаёт в свободную часть. */
  insets(place: Place): { right: number; bottom: number } {
    if (place === "race") return { right: 0, bottom: 0 };
    const r = this[place].root.getBoundingClientRect();
    if (r.width === 0) return { right: 0, bottom: 0 };
    const wide = window.innerWidth > window.innerHeight;
    return wide ? { right: window.innerWidth - r.left, bottom: 0 } : { right: 0, bottom: window.innerHeight - r.top };
  }
}
