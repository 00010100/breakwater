import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClickGuard } from "../src/app/platform/clickGuard";
import { BrowserInput } from "../src/app/platform/input";
import { PRESETS } from "../src/app/platform/keymap";
import { steerOf, TRAVELS } from "../src/app/platform/stick";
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

describe("тормоз на двух клавишах", () => {
  it("держит, пока нажата хотя бы одна, в обоих готовых раскладках", () => {
    for (const map of Object.values(PRESETS)) {
      input.keymap = map;
      for (const [first, second] of [["KeyS", "Space"], ["Space", "KeyS"]]) {
        key("keydown", first);
        expect(read().brake).toBe(true);
        key("keydown", second);
        // Двойное нажатие — та же самая команда: усилие не удваивается.
        expect(read().brake).toBe(true);
        key("keyup", first);
        expect(read().brake).toBe(true);
        key("keyup", second);
        expect(read().brake).toBe(false);
      }
    }
  });

  it("тормоз, руль и выстрел работают вместе", () => {
    key("keydown", "KeyS");
    key("keydown", "ArrowLeft");
    key("keydown", "KeyQ");
    expect(read()).toMatchObject({ steer: -1, brake: true, fire: true });
  });

  it("пауза, потеря фокуса и сворачивание отпускают обе", () => {
    for (const lose of [() => page.dispatchEvent(new Event("blur")), () => (input.active = false), () => input.clear()]) {
      key("keydown", "KeyS");
      key("keydown", "Space");
      lose();
      input.active = true;
      expect(read().brake).toBe(false);
      // Отпускание, которое пришло уже после возврата, ничего не меняет.
      key("keyup", "KeyS");
      expect(read().brake).toBe(false);
      key("keyup", "Space");
    }
  });

  it("тормозит и назначенная своя клавиша, а S без назначения нет", () => {
    input.keymap = { ...PRESETS.arrows, brake: "KeyB", brake2: "" };
    key("keydown", "KeyS");
    expect(read().brake).toBe(false);
    key("keydown", "KeyB");
    expect(read().brake).toBe(true);
  });
});

describe("выброс предмета", () => {
  const [x, y] = middle(BOOST);

  it("свайп вниз на 36 пикселей выбрасывает и на отпускании не применяет", () => {
    touch("pointerdown", 1, x, y);
    touch("pointermove", 1, x, y + 35);
    expect(read()).toMatchObject({ boost: false, dump: false });
    touch("pointermove", 1, x + 4, y + 36);
    expect(read()).toMatchObject({ boost: false, dump: true });
    touch("pointermove", 1, x + 4, y + 90);
    touch("pointerup", 1, x + 4, y + 90);
    expect(read()).toMatchObject({ boost: false, dump: false, brake: false });
  });

  it("быстрый свайп без промежуточных точек тоже выбрасывает", () => {
    touch("pointerdown", 1, x, y);
    touch("pointerup", 1, x, y + 50);
    expect(read()).toMatchObject({ boost: false, dump: true });
  });

  it("жест, который отняла система, ничего не делает", () => {
    touch("pointerdown", 1, x, y);
    touch("pointercancel", 1, x, y);
    expect(read()).toMatchObject({ boost: false, dump: false });
  });

  it("клавиша X выбрасывает один раз за нажатие", () => {
    key("keydown", "KeyX");
    key("keydown", "KeyX", true);
    expect(read().dump).toBe(true);
    expect(read().dump).toBe(false);
  });

  it("отдельная кнопка выброса работает, когда её включили", () => {
    const pads = { fire: element(FIRE), trap: element(TRAP), boost: element(BOOST), brake: element(BRAKE) };
    input = new BrowserInput(canvas, "buttons", { ...pads, dump: element(box(10, 180, 44)) });
    touch("pointerdown", 1, ...middle(box(10, 180, 44)));
    expect(read()).toMatchObject({ dump: true, boost: false, brake: false });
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
        // Предмет ждёт, пока палец отпустят: до этого его ещё можно выбросить.
        if (name === "boost") {
          expect(read()).toMatchObject({ boost: false, brake: false });
          touch("pointerup", 1, x + dx, y + dy);
        }
        const cmd = read();
        expect(cmd[name]).toBe(true);
        expect(cmd.brake).toBe(false);
        expect(cmd.dump).toBe(false);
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

describe("стик", () => {
  const ZONE = { left: 20, right: 280, top: 94, bottom: 361, width: 260, height: 267 };
  let captured: number[];
  beforeEach(() => {
    captured = [];
    canvas = Object.assign(element({ left: 0, right: SCREEN.width, top: 0, bottom: SCREEN.height, ...SCREEN }), { setPointerCapture: (id: number) => captured.push(id) });
    input = new BrowserInput(
      canvas,
      "stick",
      { fire: element(FIRE), trap: element(TRAP), boost: element(BOOST), brake: element(BRAKE) },
      { left: element(LEFT), right: element(RIGHT), zone: element(ZONE) },
    );
  });

  it("мёртвая зона 10 %, дальше кривая из документа, на полном ходу ровно единица", () => {
    for (const [x, steer] of [[0, 0], [0.1, 0], [-0.1, 0], [1, 1], [-1, -1], [1.4, 1]]) expect(steerOf(x)).toBeCloseTo(steer, 9);
    for (const x of [0.2, 0.5, 0.8]) {
      expect(steerOf(x)).toBeCloseTo(((x - 0.1) / 0.9) ** 1.25, 9);
      expect(steerOf(-x)).toBeCloseTo(-steerOf(x), 9);
    }
  });

  it("нейтраль там, где лёг палец, вертикаль руль не меняет, три чувствительности", () => {
    for (const [feel, travel] of Object.entries(TRAVELS)) {
      input.stick.feel = feel as keyof typeof TRAVELS;
      for (const [x, y] of [[90, 120], [200, 340]]) {
        touch("pointerdown", 1, x, y);
        expect(read().steer).toBe(0);
        touch("pointermove", 1, x, y - 60);
        expect(read().steer).toBe(0);
        touch("pointermove", 1, x + travel, y);
        expect(read().steer).toBe(1);
        touch("pointermove", 1, x + travel * 3, y);
        touch("pointermove", 1, x - travel / 2, y);
        expect(read().steer).toBeCloseTo(steerOf(-0.5), 9);
        touch("pointerup", 1, x - travel / 2, y);
        expect(read().steer).toBe(0);
      }
    }
    expect(captured).toHaveLength(6);
  });

  it("начинается только в своей части экрана, второй палец его не перехватывает", () => {
    for (const [x, y] of [[100, 50], [300, 200], [10, 200], [100, 370]]) {
      touch("pointerdown", 1, x, y);
      touch("pointermove", 1, x + 60, y);
      expect(read()).toMatchObject({ steer: 0, brake: false });
      touch("pointerup", 1, x + 60, y);
    }
    touch("pointerdown", 1, 100, 200);
    touch("pointermove", 1, 160, 200);
    touch("pointerdown", 2, 120, 250);
    touch("pointermove", 2, 40, 250);
    touch("pointerup", 2, 40, 250);
    expect(read().steer).toBe(1);
  });

  it("у края экрана полный руль набирается на том, что осталось, а у самой кромки стик об этом говорит", () => {
    touch("pointerdown", 1, 50, 200);
    touch("pointermove", 1, 0, 200);
    expect(read().steer).toBe(-1);
    touch("pointerup", 1, 0, 200);
    touch("pointerdown", 1, 24, 200);
    expect(input.stick.state!.cramped).toBe(false);
    touch("pointermove", 1, 0, 200);
    expect(read().steer).toBe(-1);
    // Вправо ход обычный.
    touch("pointermove", 1, 24 + 24, 200);
    expect(read().steer).toBeCloseTo(steerOf(0.5), 9);
    touch("pointerup", 1, 48, 200);
    ZONE.left = 0;
    touch("pointerdown", 1, 6, 200);
    ZONE.left = 20;
    expect(input.stick.state!.cramped).toBe(true);
  });

  it("руль, тормоз и выстрел вместе, а палец руля на чужих кнопках ничего не нажимает", () => {
    touch("pointerdown", 1, 100, 200);
    touch("pointermove", 1, 160, 200);
    touch("pointerdown", 2, ...middle(BRAKE));
    touch("pointerdown", 3, ...middle(FIRE));
    expect(read()).toMatchObject({ steer: 1, brake: true, fire: true });
    touch("pointerup", 2, ...middle(BRAKE));
    touch("pointerup", 3, ...middle(FIRE));
    touch("pointermove", 1, ...middle(BOOST));
    touch("pointermove", 1, middle(BOOST)[0], middle(BOOST)[1] + 60);
    touch("pointerup", 1, ...middle(FIRE));
    expect(read()).toMatchObject({ steer: 0, brake: false, fire: false, trap: false, boost: false, dump: false });
  });

  it("потеря фокуса, поворот экрана, пауза и отнятый палец сразу отпускают руль", () => {
    const losses = [
      () => page.dispatchEvent(new Event("blur")),
      () => page.dispatchEvent(new Event("orientationchange")),
      () => ((input.active = false), (input.active = true)),
      () => touch("pointercancel", 1, 160, 200),
      () => touch("lostpointercapture", 1, 160, 200),
    ];
    for (const lose of losses) {
      touch("pointerdown", 1, 100, 200);
      touch("pointermove", 1, 160, 200);
      expect(read().steer).toBe(1);
      lose();
      expect(read().steer).toBe(0);
      expect(input.stick.held).toBe(false);
      touch("pointermove", 1, 170, 200);
      expect(read().steer).toBe(0);
    }
  });
});

describe("щелчок сквозь закрытую панель", () => {
  it("второй щелчок сразу после закрытия ни до чего не доходит, следующий работает", () => {
    let now = 1000;
    const guard = new ClickGuard(page, () => now);
    const seen: string[] = [];
    page.addEventListener("click", () => seen.push("click"));
    const click = () => page.dispatchEvent(new Event("click", { cancelable: true }));
    click();
    guard.hold();
    now += 200;
    click();
    expect(seen).toHaveLength(1);
    now += 200;
    click();
    expect(seen).toHaveLength(2);
  });
});
