import type { Vec2 } from "./spline";
import { crossGate, type Track, type TrackLocation } from "./track";
import type { LapRecord, RaceState, SimEvent } from "./types";

const newRace = (): RaceState => ({
  lap: 0,
  nextGate: 0,
  lapTime: 0,
  touches: 0,
  strips: [],
  returns: 0,
  laps: [],
  best: null,
});

/**
 * Правила круга: ворота по порядку, таймер, полосы подзарядки.
 * Не знает про физику: получает только движение машины за такт.
 */
export class RaceRules {
  readonly state: RaceState = newRace();
  private readonly track: Track;

  constructor(track: Track) {
    this.track = track;
  }

  update(from: Vec2, to: Vec2, location: TrackLocation, dt: number, events: SimEvent[]): void {
    const { state, track } = this;
    if (state.lap > 0) state.lapTime += dt;

    // Ворота засчитываются только по порядку и только по ходу движения.
    const t = crossGate(track.gates[state.nextGate], from, to);
    if (t !== null) {
      if (state.nextGate === 0) this.crossFinish((1 - t) * dt, events);
      state.nextGate = (state.nextGate + 1) % track.gates.length;
    }

    if (state.lap === 0) return;
    for (const strip of track.strips) {
      if (location.path !== strip.path || state.strips.includes(strip.id)) continue;
      if (location.s < strip.from || location.s > strip.to) continue;
      if (Math.abs(location.offset - strip.offset) > strip.width / 2) continue;
      state.strips.push(strip.id);
      events.push({ type: "strip", id: strip.id });
    }
  }

  touch(events: SimEvent[]): void {
    this.state.touches += 1;
    events.push({ type: "touch" });
  }

  returned(events: SimEvent[]): void {
    this.state.returns += 1;
    events.push({ type: "return" });
  }

  /**
   * Лежит ли точка между последними пройденными и следующими воротами.
   * Только туда можно возвращать машину, чтобы возврат ничего не срезал.
   */
  allows(progress: number): boolean {
    const { gates, main } = this.track;
    const { nextGate } = this.state;
    const last = gates[(nextGate + gates.length - 1) % gates.length].at;
    const span = main.wrap(gates[nextGate].at - last) || main.length;
    return main.wrap(progress - last) <= span;
  }

  /** after — сколько секунд такта прошло уже за линией. */
  private crossFinish(after: number, events: SimEvent[]): void {
    const { state } = this;
    if (state.lap > 0) {
      const record: LapRecord = {
        time: state.lapTime - after,
        touches: state.touches,
        strips: state.strips.length,
        returns: state.returns,
      };
      state.laps.push(record);
      state.best = state.best === null ? record.time : Math.min(state.best, record.time);
      events.push({ type: "lap", record });
    }
    state.lap += 1;
    state.lapTime = after;
    state.touches = 0;
    state.strips = [];
    state.returns = 0;
  }
}
