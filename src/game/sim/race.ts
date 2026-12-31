import type { Vec3 } from "./relief";
import type { Vec2 } from "./spline";
import { list, maybe, type StateIO } from "./state";
import { crossGate, type Track, type TrackLocation } from "./track";
import type { LapRecord, RaceState, SimEvent } from "./types";

const newRace = (rows: number): RaceState => ({
  lap: 0,
  nextGate: 0,
  lapTime: 0,
  touches: 0,
  strips: [],
  taken: Array(rows).fill(0),
  frenzied: false,
  dry: 0,
  eased: false,
  returns: 0,
  laps: [],
  best: null,
  time: 0,
  splits: [],
  finish: null,
});

/**
 * Правила для одной машины: ворота по порядку, круги, финиш, полосы подзарядки.
 * Не знает про физику: получает только движение машины за такт.
 */
export class RaceRules {
  readonly state: RaceState;
  private readonly track: Track;
  /** Сколько кругов в гонке. */
  private readonly total: number;

  constructor(track: Track, total = Infinity) {
    this.track = track;
    this.total = total;
    this.state = newRace(track.rows.length);
  }

  /** low — колёса на дороге: пролететь над полосой подзарядки мало. */
  update(from: Vec2, to: Vec3, location: TrackLocation, dt: number, events: SimEvent[], low = true): void {
    const { state, track } = this;
    state.time += dt;
    if (state.lap > 0) state.lapTime += dt;

    // Ворота засчитываются только по порядку и только по ходу движения.
    const t = crossGate(track.gates[state.nextGate], from, to);
    if (t !== null) {
      const after = (1 - t) * dt;
      state.splits.push(state.time - after);
      if (state.nextGate === 0) this.crossFinish(after, events);
      state.nextGate = (state.nextGate + 1) % track.gates.length;
    }

    if (state.lap === 0 || !low) return;
    for (const strip of track.strips) {
      if (location.path !== strip.path || state.strips.includes(strip.id)) continue;
      if (location.s < strip.from || location.s > strip.to) continue;
      if (Math.abs(location.offset - strip.offset) > strip.width / 2) continue;
      state.strips.push(strip.id);
      events.push({ type: "strip", id: strip.id });
    }
  }

  /** Машина уже финишировала: идут только часы. */
  wait(dt: number): void {
    this.state.time += dt;
  }

  sync(io: StateIO): void {
    const { state: s, track } = this;
    s.lap = io.int(s.lap);
    s.nextGate = io.int(s.nextGate);
    s.lapTime = io.num(s.lapTime);
    s.touches = io.int(s.touches);
    s.strips = track.strips.map((strip) => strip.id).filter((id) => io.flag(s.strips.includes(id)));
    s.taken = s.taken.map((pass) => io.int(pass));
    s.frenzied = io.flag(s.frenzied);
    s.dry = io.int(s.dry);
    s.eased = io.flag(s.eased);
    s.returns = io.int(s.returns);
    s.laps = list(io, s.laps, (l) => ({
      time: io.num(l?.time ?? 0),
      touches: io.int(l?.touches ?? 0),
      strips: io.int(l?.strips ?? 0),
      returns: io.int(l?.returns ?? 0),
      eased: io.flag(l?.eased ?? false),
    }));
    s.best = maybe(io, s.best);
    s.time = io.num(s.time);
    s.splits = list(io, s.splits, (t) => io.num(t ?? 0));
    s.finish = maybe(io, s.finish);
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
    const { last, span } = this.section();
    return this.track.main.wrap(progress - last) <= span;
  }

  /**
   * Метры от линии старта: пройденные круги, последние засчитанные ворота и
   * место между ними и следующими. Срезка и езда назад вперёд не продвигают.
   */
  distance(progress: number): number {
    const { main } = this.track;
    const { last, span } = this.section();
    let past = main.wrap(progress - last);
    // Вне своего участка: откатилась за последние ворота или оказалась за следующими.
    if (past > span) past = past > (span + main.length) / 2 ? 0 : span;
    return (this.state.lap - 1) * main.length + last + past;
  }

  /** Участок между последними пройденными и следующими воротами. */
  private section(): { last: number; span: number } {
    const { gates, main } = this.track;
    const { nextGate } = this.state;
    const last = gates[(nextGate + gates.length - 1) % gates.length].at;
    return { last, span: main.wrap(gates[nextGate].at - last) || main.length };
  }

  /** after — сколько секунд такта прошло уже за линией. */
  private crossFinish(after: number, events: SimEvent[]): void {
    const { state } = this;
    if (state.lap > 0 && state.finish === null) {
      const record: LapRecord = {
        time: state.lapTime - after,
        touches: state.touches,
        strips: state.strips.length,
        returns: state.returns,
        eased: state.eased,
      };
      state.laps.push(record);
      // Круг, который машина доехала одна и с ускорением за это, рекордом не бывает.
      if (!state.eased) state.best = state.best === null ? record.time : Math.min(state.best, record.time);
      events.push({ type: "lap", record });
      if (state.laps.length === this.total) {
        state.finish = state.time - after;
        events.push({ type: "finish" });
      }
    }
    state.lap += 1;
    state.lapTime = after;
    state.touches = 0;
    state.strips = [];
    state.returns = 0;
  }
}
