import { describe, expect, it } from "vitest";
import { seeded } from "../src/game/ai/random";
import { atan2, cos, hypot, sin, tan } from "../src/game/sim/math";

/** Контрольная сумма точных битов: меняется от любого отличия в последнем знаке. */
class Bits {
  private hash = 0x811c9dc5;
  private readonly view = new DataView(new ArrayBuffer(8));
  add(x: number): void {
    this.view.setFloat64(0, x);
    for (let i = 0; i < 8; i++) this.hash = Math.imul(this.hash ^ this.view.getUint8(i), 0x01000193);
  }
  get hex(): string {
    return (this.hash >>> 0).toString(16);
  }
}

describe("математика симуляции", () => {
  it("даёт одни и те же биты в любом движке", () => {
    const random = seeded(7);
    const bits = new Bits();
    for (let i = 0; i < 20_000; i++) {
      const x = (random() - 0.5) * [0.3, 3, 14, 200][i % 4];
      const y = (random() - 0.5) * [1, 1e-6, 100][i % 3];
      for (const v of [sin(x), cos(x), atan2(y, x), hypot(x, y)]) bits.add(v);
    }
    // Числа посчитаны один раз. Если тест упал, заезды на сервере и в браузере разойдутся.
    expect(bits.hex).toBe("b2d4bbae");
  });

  it("совпадает с Math с точностью до последних знаков", () => {
    const random = seeded(11);
    for (let i = 0; i < 20_000; i++) {
      const x = (random() - 0.5) * 20;
      const y = (random() - 0.5) * 20;
      expect(Math.abs(sin(x) - Math.sin(x))).toBeLessThan(3e-16);
      expect(Math.abs(cos(x) - Math.cos(x))).toBeLessThan(3e-16);
      expect(Math.abs(atan2(y, x) - Math.atan2(y, x))).toBeLessThan(9e-16);
      expect(Math.abs(hypot(x, y) - Math.hypot(x, y))).toBeLessThan(4e-15);
    }
    expect(tan(0.6)).toBeCloseTo(Math.tan(0.6), 15);
  });

  it("считает края: ноль, четверти оборота, оси", () => {
    expect(sin(0)).toBe(0);
    expect(cos(0)).toBe(1);
    expect(sin(Math.PI)).toBeCloseTo(0, 15);
    expect(cos(Math.PI / 2)).toBeCloseTo(0, 15);
    expect(atan2(0, 1)).toBe(0);
    expect(atan2(0, -1)).toBe(Math.PI);
    expect(atan2(-1, 0)).toBe(-Math.PI / 2);
    expect(hypot(0, 0)).toBe(0);
    expect(hypot(-3, 4)).toBe(5);
  });

  it("симуляция и боты не берут функции, которые в браузерах разные", () => {
    const files = import.meta.glob<string>("../src/game/{sim,ai}/*.ts", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(files).length).toBeGreaterThan(10);
    for (const [name, text] of Object.entries(files)) {
      const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
      expect(code, name).not.toMatch(/Math\.(a?sinh?|a?cosh?|a?tanh?|atan2|hypot|expm?1?|log\w*|pow|cbrt)\b|\*\*/);
    }
  });
});
