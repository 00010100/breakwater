import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserInput } from "../src/app/platform/input";
import { PRESETS } from "../src/app/platform/keymap";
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

const FIRE = box(100, 86, 66);
const TRAP = box(18, 86, 66);
const BOOST = box(59, 160, 66);
const BRAKE = box(60, 14, 64);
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
    boost: element(BOOST),
    brake: element(BRAKE),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("клавиатура", () => {
  it("руль и тормоз держатся, оружие срабатывает один раз по нажатию", () => {
    for (const map of Object.values(PRESETS)) {
      input.keymap = map;
      key("keydown", map.left);
      key("keydown", map.brake);
      key("keydown", map.front);
      expect(read()).toMatchObject({ steer: -1, brake: true, fire: true, trap: false });
      key("keydown", map.front, true);
      key("keydown", map.rear);
      expect(read()).toMatchObject({ steer: -1, brake: true, fire: false, trap: true });
      key("keyup", map.left);
      key("keyup", map.brake);
      expect(read()).toMatchObject({ steer: 0, brake: false, fire: false, trap: false });
    }
  });

  it("пробел держит тормоз: ни выстрела, ни прокрутки страницы", () => {
    expect(key("keydown", "Space").defaultPrevented).toBe(true);
    for (let i = 0; i < 40; i++) {
      expect(key("keydown", "Space", true).defaultPrevented).toBe(true);
      expect(read()).toMatchObject({ brake: true, fire: false, trap: false });
    }
    // Отпускание тоже наше: кнопка под фокусом иначе нажалась бы.
    expect(key("keyup", "Space").defaultPrevented).toBe(true);
    expect(read().brake).toBe(false);
  });

  it("клавиши чужой раскладки и системные сочетания игра не трогает", () => {
    expect(key("keydown", "KeyA").defaultPrevented).toBe(false);
    expect(read().steer).toBe(0);
    for (const mod of ["ctrlKey", "metaKey", "altKey"]) {
      const e = Object.assign(new Event("keydown", { cancelable: true }), { code: "KeyR", repeat: false, [mod]: true });
      page.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(read()).toMatchObject({ steer: 0, brake: false, fire: false });
  });

  it("пауза, потеря фокуса и меню отпускают всё, что было нажато", () => {
    const hold = () => {
      key("keydown", "ArrowRight");
      key("keydown", "Space");
      key("keydown", "KeyQ");
    };
    hold();
    page.dispatchEvent(new Event("blur"));
    expect(read()).toMatchObject({ steer: 0, brake: false, fire: false });
    hold();
    input.active = false;
    // В меню клавиши ничего не копят, страница получает их как обычно.
    expect(key("keydown", "KeyE").defaultPrevented).toBe(false);
    input.active = true;
    expect(read()).toMatchObject({ steer: 0, brake: false, fire: false, trap: false });
    // Клавишу так и не отпускали: система повторяет нажатие, и тормоз снова работает.
    key("keydown", "Space", true);
    key("keydown", "KeyQ", true);
    expect(read()).toMatchObject({ brake: true, fire: false });
  });
});

describe("касания", () => {
  it("кнопки оружия срабатывают и рядом с краем, тормоз при этом не жмётся", () => {
    for (const [pad, name] of [
      [FIRE, "fire"],
      [TRAP, "trap"],
      [BOOST, "boost"],
    ] as const) {
      const [x, y] = middle(pad);
      for (const [dx, dy] of [
        [0, 0],
        [0, name === "boost" ? -45 : 0],
        [name === "fire" ? -45 : name === "trap" ? 45 : 0, 0],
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
    for (const [x, y] of [middle(BRAKE), [360, 330], [470, 290]] as const) {
      touch("pointerdown", 2, x, y);
      expect(read()).toMatchObject({ brake: true, fire: false, trap: false });
      expect(read().brake).toBe(true);
      touch("pointerup", 2, x, y);
      expect(read().brake).toBe(false);
    }
  });

  it("промах выше оружия, рядом с предметом, машину не тормозит", () => {
    for (const [x, y] of [[500, 60], [520, 150], [650, 130]]) {
      touch("pointerdown", 2, x, y);
      expect(read()).toMatchObject({ brake: false, fire: false, trap: false, boost: false });
      touch("pointerup", 2, x, y);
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
    input = new BrowserInput(canvas, "buttons", { fire: hidden, trap: hidden, boost: hidden, brake: hidden });
    touch("pointerdown", 1, ...middle(FIRE));
    expect(read()).toMatchObject({ brake: true, fire: false });
  });

  it("палец, который отняла система, руль и тормоз не держит", () => {
    touch("pointerdown", 1, 60, 300);
    touch("pointerdown", 2, ...middle(BRAKE));
    touch("pointercancel", 1, 60, 300);
    touch("pointercancel", 2, ...middle(BRAKE));
    expect(read()).toMatchObject({ steer: 0, brake: false });
  });

  it("сброс ввода отменяет и нажатое оружие", () => {
    key("keydown", "KeyQ");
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
      { fire: element(FIRE), trap: element(TRAP), boost: element(BOOST), brake: element(BRAKE) },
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
