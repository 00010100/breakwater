import type { RaceLike } from "../../game/match";
import { COMBAT } from "../../game/content/weapons";
import type { Slot } from "../../game/sim/types";
import type { WeaponPads } from "../platform/input";
import { type KeyMap, keyName } from "../platform/keymap";
import { el, setText } from "./dom";
import { ICONS } from "./icons";
import { MODULE_NAME } from "./words";

/** Делений на полосе брони. */
const PLATES = 5;
/** Сколько секунд кнопка трясётся, если модуль не сработал. */
const SHAKE_SECONDS = 0.25;

interface Pad {
  root: HTMLElement;
  icon: HTMLElement;
  key: HTMLElement;
  label: HTMLElement;
  drawn: { kind: string; state: string; cool: string };
  shake: number;
}

/** Броня, заряды и две кнопки оружия. */
export class WeaponHud {
  readonly pads: WeaponPads;
  private readonly panel: HTMLElement;
  private readonly plates: HTMLElement[];
  private readonly cells: HTMLElement[];
  private readonly slots: Record<Slot, Pad>;
  private drawnArmour = "";
  private drawnEnergy = "";

  constructor(root: HTMLElement, brake: HTMLElement) {
    this.panel = el("div", "power", root);
    el("i", "icon shield", this.panel).innerHTML = ICONS.shield;
    const bar = el("div", "bar", this.panel);
    this.plates = Array.from({ length: PLATES }, () => el("div", "fill", el("div", "plate", bar)));
    el("i", "icon bolt", this.panel).innerHTML = ICONS.bolt;
    const row = el("div", "cells", this.panel);
    this.cells = Array.from({ length: COMBAT.energy.max }, () => el("div", "fill", el("div", "cell", row)));

    const pad = (name: string): Pad => {
      const node = el("div", `weapon ${name}`, root);
      const icon = el("i", "icon", node);
      const key = el("kbd", "", node);
      const label = el("span", "label", node);
      return { root: node, icon, key, label, drawn: { kind: "", state: "", cool: "" }, shake: 0 };
    };
    this.slots = { front: pad("front"), rear: pad("rear") };
    this.pads = { fire: this.slots.front.root, trap: this.slots.rear.root, brake };
  }

  /** Подписать кнопки клавишами действующей раскладки. */
  showKeys(map: KeyMap): void {
    setText(this.slots.front.key, keyName(map.front));
    setText(this.slots.rear.key, keyName(map.rear));
  }

  /** Кнопку нажали, но модуль не готов. */
  refuse(slot: Slot): void {
    this.slots[slot].shake = SHAKE_SECONDS;
  }

  reset(): void {
    this.slots.front.shake = 0;
    this.slots.rear.shake = 0;
  }

  frame({ player }: RaceLike, frameSeconds: number): void {
    const { fighter } = player;
    const part = fighter.breach > 0 ? 1 - fighter.breach / COMBAT.breach.seconds : fighter.armour / fighter.maxArmour;
    const mood = fighter.breach > 0 ? "broken" : part <= 0.4 ? "low" : "ok";
    const armour = `${mood} ${Math.round(part * 100)}`;
    if (armour !== this.drawnArmour) {
      this.drawnArmour = armour;
      this.panel.dataset.armour = mood;
      this.plates.forEach((plate, i) => {
        const full = Math.min(1, Math.max(0, part * PLATES - i));
        plate.style.width = `${Math.round(full * 100)}%`;
      });
    }

    // Следующий заряд наполняется на глазах.
    const energy = `${fighter.energy} ${Math.round(fighter.charge * 20)}`;
    if (energy !== this.drawnEnergy) {
      this.drawnEnergy = energy;
      this.cells.forEach((cell, i) => {
        const full = i < fighter.energy;
        cell.style.width = `${full ? 100 : i === fighter.energy ? Math.round(fighter.charge * 20) * 5 : 0}%`;
        cell.classList.toggle("full", full);
      });
    }

    this.show("front", player, frameSeconds);
    this.show("rear", player, frameSeconds);
  }

  private show(slot: Slot, player: RaceLike["player"], frameSeconds: number): void {
    const pad = this.slots[slot];
    const { fighter } = player;
    const { kind, cooldown } = fighter.loadout[slot];
    const state = player.canFight ? (fighter.denial(slot) ?? "ready") : "locked";
    const cool = (Math.round((fighter.cooldown[slot] / cooldown) * 50) / 50).toString();
    const { drawn, root } = pad;
    if (drawn.kind !== kind) {
      drawn.kind = kind;
      pad.icon.innerHTML = ICONS[kind];
      root.setAttribute("aria-label", MODULE_NAME[kind]);
      pad.label.textContent = MODULE_NAME[kind].toLowerCase();
    }
    if (drawn.state !== state) {
      drawn.state = state;
      root.dataset.state = state;
    }
    if (drawn.cool !== cool) {
      drawn.cool = cool;
      root.style.setProperty("--cool", cool);
    }
    if (pad.shake > 0) pad.shake -= frameSeconds;
    root.classList.toggle("refuse", pad.shake > 0);
  }
}
