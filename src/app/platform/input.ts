import type { Commands } from "../../game/sim/types";

/**
 * Ввод браузера → буфер команд.
 * ПК: A/D или стрелки — руль, S или ↓ — тормоз, R — вернуть машину.
 * Телефон: левая четверть экрана — влево, вторая четверть — вправо,
 * правая половина — тормоз. Каждый палец отслеживается по своему pointerId.
 */
export class BrowserInput {
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, "left" | "right" | "brake">();
  private resetRequested = false;
  private readonly target: HTMLElement;

  constructor(target: HTMLElement) {
    this.target = target;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.clear);
    target.addEventListener("pointerdown", this.onPointer);
    target.addEventListener("pointermove", this.onPointer);
    target.addEventListener("pointerup", this.onPointerEnd);
    target.addEventListener("pointercancel", this.onPointerEnd);
    target.addEventListener("pointerleave", this.onPointerEnd);
    target.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.code === "KeyR") this.resetRequested = true;
    this.keys.add(e.code);
    if (e.code.startsWith("Arrow")) e.preventDefault();
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onPointer = (e: PointerEvent) => {
    if (e.type === "pointermove" && !this.pointers.has(e.pointerId)) return;
    const rect = this.target.getBoundingClientRect();
    const u = (e.clientX - rect.left) / Math.max(1, rect.width);
    const zone = u < 0.25 ? "left" : u < 0.5 ? "right" : "brake";
    this.pointers.set(e.pointerId, zone);
  };

  private onPointerEnd = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
  };

  /** Сброс ввода: blur, пауза, возврат из фона. */
  clear = () => {
    this.keys.clear();
    this.pointers.clear();
  };

  /** Заполняет команды текущего такта. */
  read(out: Commands): void {
    const k = this.keys;
    let steer = 0;
    if (k.has("KeyA") || k.has("ArrowLeft")) steer -= 1;
    if (k.has("KeyD") || k.has("ArrowRight")) steer += 1;
    let brake = k.has("KeyS") || k.has("ArrowDown");
    for (const zone of this.pointers.values()) {
      if (zone === "left") steer -= 1;
      else if (zone === "right") steer += 1;
      else brake = true;
    }
    out.steer = Math.max(-1, Math.min(1, steer));
    out.brake = brake;
  }

  consumeReset(): boolean {
    const r = this.resetRequested;
    this.resetRequested = false;
    return r;
  }
}
