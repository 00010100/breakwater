import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserInput } from "../src/app/platform/input";
import { createCommands } from "../src/game/sim/types";

/** Экран телефона 667 × 375: canvas на весь экран, кнопки там же, где в style.css. */
const SCREEN = { width: 667, height: 375 };
const box = (right: number, bottom: number, size: number) => ({
  left: SCREEN.width - right - size,
  right: SCREEN.width - right,
  top: SCREEN.height - bottom - size,
  width: size,
  height: size,
});
const element = (rect: object) =>
  Object.assign(new EventTarget(), { getBoundingClientRect: () => rect }) as unknown as HTMLElement;

const FIRE = box(114, 100, 76);
const TRAP = box(24, 100, 76);
const BRAKE = box(72, 24, 62);
const LEFT = box(559, 30, 88);
const RIGHT = box(457, 30, 88);
const middle = (r: ReturnType<typeof box>) => [r.left + r.width / 2, r.top + r.height / 2] as const;

let canvas: HTMLElement;
let input: BrowserInput;
let page: EventTarget;

const touch = (type: string, id: number, x: number, y: number) =>
  canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: id, clientX: x, clientY: y }));
const key = (type: string, code: string, repeat = false) => {
  const e = Object.assign(new Event(type, { cancelable: true }), { code, repeat });
  page.dispatchEvent(e);
  return e;
};
const read = () => {
  const out = createCommands();
  input.read(out);
  return out;
};

beforeEach(() => {
  page = new EventTarget();
  vi.stubGlobal("window", page);
  canvas = element({ left: 0, top: 0, ...SCREEN });
  input = new BrowserInput(canvas, "buttons", {
    fire: element(FIRE),
    trap: element(TRAP),
    brake: element(BRAKE),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("клавиатура", () => {
  it("пробел стреляет, Shift и E сбрасывают ловушку, одно нажатие — один раз", () => {
    expect(key("keydown", "Space").defaultPrevented).toBe(true);
    expect(read()).toMatchObject({ fire: true, trap: false });
    key("keydown", "Space", true);
    expect(read().fire).toBe(false);
    for (const code of ["ShiftLeft", "ShiftRight", "KeyE"]) {
      key("keydown", code);
      expect(read()).toMatchObject({ fire: false, trap: true });
      expect(read().trap).toBe(false);
    }
  });
});

describe("касания", () => {
  it("кнопки оружия срабатывают и рядом с краем, тормоз при этом не жмётся", () => {
    for (const [pad, name] of [
      [FIRE, "fire"],
      [TRAP, "trap"],
    ] as const) {
      const [x, y] = middle(pad);
      for (const [dx, dy] of [
        [0, 0],
        [0, -45],
        [name === "fire" ? -45 : 45, 0],
      ]) {
        touch("pointerdown", 1, x + dx, y + dy);
        const cmd = read();
        expect(cmd[name]).toBe(true);
        expect(cmd.brake).toBe(false);
        expect(read()[name]).toBe(false);
        touch("pointerup", 1, x, y);
      }
    }
  });

  it("всё остальное справа — тормоз, пока палец на экране", () => {
    for (const [x, y] of [middle(BRAKE), [360, 330], [500, 60]] as const) {
      touch("pointerdown", 2, x, y);
      expect(read()).toMatchObject({ brake: true, fire: false, trap: false });
      expect(read().brake).toBe(true);
      touch("pointerup", 2, x, y);
      expect(read().brake).toBe(false);
    }
  });

  it("можно рулить, тормозить и стрелять тремя пальцами сразу", () => {
    touch("pointerdown", 1, 60, 300);
    touch("pointerdown", 2, ...middle(BRAKE));
    touch("pointerdown", 3, ...middle(FIRE));
    expect(read()).toMatchObject({ steer: -1, brake: true, fire: true, trap: false });
    // Палец съехал с кнопки оружия: это не превращается ни в руль, ни в тормоз.
    touch("pointerup", 2, ...middle(BRAKE));
    touch("pointermove", 3, 200, 200);
    expect(read()).toMatchObject({ steer: -1, brake: false, fire: false });
  });

  it("скрытые на ПК кнопки не мешают: правая половина остаётся тормозом", () => {
    const hidden = element({ left: 0, top: 0, width: 0, height: 0 });
    input = new BrowserInput(canvas, "buttons", { fire: hidden, trap: hidden, brake: hidden });
    touch("pointerdown", 1, ...middle(FIRE));
    expect(read()).toMatchObject({ brake: true, fire: false });
  });

  it("сброс ввода отменяет и нажатое оружие", () => {
    key("keydown", "Space");
    input.clear();
    expect(read().fire).toBe(false);
  });
});

describe("нарисованные кнопки руля", () => {
  beforeEach(() => {
    canvas = element({ left: 0, top: 0, ...SCREEN });
    input = new BrowserInput(
      canvas,
      "buttons",
      { fire: element(FIRE), trap: element(TRAP), brake: element(BRAKE) },
      { left: element(LEFT), right: element(RIGHT) },
    );
  });

  it("палец на кнопке поворачивает в её сторону, граница между кнопками", () => {
    touch("pointerdown", 1, ...middle(LEFT));
    expect(read().steer).toBe(-1);
    // Палец соскользнул на соседнюю кнопку.
    touch("pointermove", 1, ...middle(RIGHT));
    expect(read().steer).toBe(1);
    touch("pointermove", 1, LEFT.right - 2, 300);
    expect(read().steer).toBe(-1);
    touch("pointerup", 1, 0, 0);
    expect(read().steer).toBe(0);
  });

  it("руль, тормоз и ракета работают тремя пальцами сразу", () => {
    touch("pointerdown", 1, ...middle(RIGHT));
    touch("pointerdown", 2, ...middle(BRAKE));
    touch("pointerdown", 3, ...middle(FIRE));
    expect(read()).toMatchObject({ steer: 1, brake: true, fire: true, trap: false });
    expect(read()).toMatchObject({ steer: 1, brake: true, fire: false });
  });
});
