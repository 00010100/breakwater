import type { Threat } from "../../game/sim/threats";

/** Время до контакта → частота пульса, Гц. Между точками плавно, скачков нет. */
const PULSE: readonly (readonly [eta: number, hz: number])[] = [
  [0.6, 2.5],
  [0.9, 2],
  [1.6, 1.2],
  [2.4, 0.8],
];
/** Мишень раскрыта за столько секунд до контакта и собрана за столько. */
const OPEN = 2;
const SHUT = 0.6;
/** Прогноз дрогнул на пару кадров, а ракета летит: мишень не моргает, секунды. */
const HOLD = 0.08;
/** Ракета спереди, если она в этом секторе. Обратно в тыл — только с запасом, чтобы мишень не прыгала. */
const FRONT = { enter: 0.25, leave: -0.1 };

export function pulseOf(eta: number): number {
  if (eta <= PULSE[0][0]) return PULSE[0][1];
  for (let i = 1; i < PULSE.length; i++) {
    const [[a, from], [b, to]] = [PULSE[i - 1], PULSE[i]];
    if (eta <= b) return from + ((eta - a) / (b - a)) * (to - from);
  }
  return PULSE[PULSE.length - 1][1];
}

/** Насколько мишень собралась: 0 — ракета ещё далеко, 1 — вот-вот ударит. */
export const closeness = (eta: number): number => Math.min(1, Math.max(0, (OPEN - eta) / (OPEN - SHUT)));

export interface Danger {
  id: number;
  eta: number;
  homing: boolean;
  /** Где ракета. */
  x: number;
  y: number;
  /** Ракета впереди машины. */
  ahead: boolean;
  /** Сколько ракет летит в машину. */
  count: number;
  /** Пульс, доля периода. */
  phase: number;
}

/**
 * За какой ракетой следит мишень: за той, что ударит раньше. Фаза пульса идёт
 * сама по себе и не начинается заново, когда меняется частота или ракета.
 */
export class DangerWatch {
  private last: { threat: Threat; lost: number; ahead: boolean } | null = null;
  private phase = 0;

  /** alive — ракеты, которые ещё летят: сбитую и взорвавшуюся не ждём ни кадра. */
  update(threats: readonly Threat[], alive: ReadonlySet<number>, car: { x: number; y: number; heading: number }, frameSeconds: number): Danger | null {
    const flying = threats.filter((t) => t.flying);
    const [first] = flying;
    const { last } = this;
    if (first) this.last = { threat: first, lost: 0, ahead: last?.ahead ?? false };
    else if (last && alive.has(last.threat.id!) && last.lost + frameSeconds <= HOLD) {
      last.lost += frameSeconds;
      last.threat = { ...last.threat, eta: Math.max(0, last.threat.eta! - frameSeconds) };
    } else this.last = null;
    if (!this.last) return null;

    const { threat } = this.last;
    const [dx, dy] = [threat.x - car.x, threat.y - car.y];
    const along = (dx * Math.sin(car.heading) + dy * Math.cos(car.heading)) / (Math.hypot(dx, dy) || 1);
    // Новая ракета своё место выбирает заново.
    const was = last !== null && last.threat.id === threat.id && this.last.ahead;
    this.last.ahead = along > (was ? FRONT.leave : FRONT.enter);
    this.phase = (this.phase + pulseOf(threat.eta!) * frameSeconds) % 1;
    return { id: threat.id!, eta: threat.eta!, homing: threat.homing, x: threat.x, y: threat.y, ahead: this.last.ahead, count: Math.max(1, flying.length), phase: this.phase };
  }

  clear(): void {
    this.last = null;
  }
}
