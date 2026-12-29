import { describe, expect, it } from "vitest";
import { RaceRules } from "../src/game/sim/race";
import { gapSeconds, standings } from "../src/game/sim/standings";
import { locate, MAIN } from "../src/game/sim/track";
import type { SimEvent } from "../src/game/sim/types";
import { track } from "./helpers";

const L = track.main.length;
const branch = track.branches[0];

/** Точка-машина без физики: едет по центру выбранной ветки. */
class Dot {
  readonly rules: RaceRules;
  readonly route: string;
  at: number;
  distance = 0;

  constructor(at: number, route = MAIN, laps = 3) {
    this.at = at;
    this.route = route;
    this.rules = new RaceRules(track, laps);
    this.move(0);
  }
  get race() {
    return this.rules.state;
  }
  private point(s: number) {
    const m = track.main.wrap(s);
    if (this.route === MAIN || m <= branch.from || m >= branch.to) return track.main.at(m);
    return branch.path.at(((m - branch.from) / (branch.to - branch.from)) * branch.path.length);
  }
  /** Проехать by метров прогресса. Минус — назад. */
  move(by: number): this {
    const events: SimEvent[] = [];
    const n = Math.max(1, Math.ceil(Math.abs(by) / 0.5));
    for (let i = 0; i < n; i++) {
      const from = this.point(this.at);
      this.at += by / n;
      const to = this.point(this.at);
      const location = locate(track, to.x, to.y);
      this.rules.update(from, to, location, 1 / 60, events);
      this.distance = this.rules.distance(location.progress);
    }
    return this;
  }
  /** Оказаться в другом месте, минуя ворота. */
  jump(to: number): this {
    this.at = to;
    return this.move(0);
  }
}

describe("пройденный путь", () => {
  it("растёт вместе с машиной от решётки до финиша по обеим веткам", () => {
    for (const route of [MAIN, branch.id]) {
      const car = new Dot(-20, route);
      expect(car.distance).toBeCloseTo(-20, 0);
      let last = car.distance;
      for (let i = 0; i < 3 * L + 10; i += 3) {
        car.move(3);
        expect(car.distance).toBeGreaterThanOrEqual(last - 0.6);
        expect(Math.abs(car.distance - car.at)).toBeLessThan(3);
        last = car.distance;
      }
    }
  });

  it("срезка мимо ворот не продвигает дальше этих ворот", () => {
    const [, next, after] = track.gates;
    const car = new Dot(-10).move(30).jump(after.at + 40);
    expect(car.distance).toBeLessThanOrEqual(next.at + 1);
  });

  it("езда назад через финиш и ворота не добавляет круг", () => {
    const car = new Dot(-10).move(20);
    car.move(-60);
    expect(car.distance).toBeLessThan(1);
    expect(car.race.lap).toBe(1);
  });
});

describe("места", () => {
  it("на развилке сравнивает машины на разных ветках по доле пути", () => {
    // Длинная ветка длиннее в метрах, но середина у обеих веток одна и та же.
    const mid = (branch.from + branch.to) / 2;
    const short = new Dot(-10).move(10 + mid - 8);
    const long = new Dot(-10, branch.id).move(10 + mid + 8);
    expect(locate(track, ...xy(short)).path).toBe(MAIN);
    expect(locate(track, ...xy(long)).path).toBe(branch.id);
    expect(standings([short, long])).toEqual([long, short]);
    short.move(20);
    expect(standings([short, long])).toEqual([short, long]);
    // После слияния порядок тот же, скачка нет.
    short.move(branch.to + 10 - short.at);
    long.move(branch.to + 5 - long.at);
    expect(standings([long, short])).toEqual([short, long]);
  });

  it("круг важнее места на трассе", () => {
    const lapped = new Dot(-10).move(L - 20);
    const leader = new Dot(-10).move(L + 30);
    expect(standings([lapped, leader])).toEqual([leader, lapped]);
  });

  it("финиш фиксирует место: по времени и выше всех, кто ещё едет", () => {
    const first = new Dot(-10).move(3 * L + 12);
    const second = new Dot(-16).move(3 * L + 18);
    const still = new Dot(-10).move(3 * L - 5);
    expect(first.race.finish).not.toBeNull();
    expect(second.race.finish!).toBeGreaterThan(first.race.finish!);
    expect(standings([still, second, first])).toEqual([first, second, still]);
    // Кто уехал после финиша дальше, уже не важно.
    second.move(300);
    expect(standings([still, second, first])).toEqual([first, second, still]);
    expect(second.race.laps).toHaveLength(3);
  });

  it("отрыв считается на последних общих воротах", () => {
    const ahead = new Dot(-10).move(200);
    const behind = new Dot(-40).move(200);
    // 30 метров по полметра за такт — это секунда.
    expect(gapSeconds(ahead, behind)).toBeCloseTo(1, 1);
    expect(gapSeconds(new Dot(-10), behind)).toBeNull();
  });
});

const xy = (d: Dot): [number, number] => {
  const p = d["point"](d.at);
  return [p.x, p.y];
};
