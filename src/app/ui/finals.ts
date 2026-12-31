import type { RaceLike } from "../../game/match";
import { toMs } from "../../online/laps";
import { cssColor, formatGapMs, formatTime } from "./format";

/** Строка итоговой таблицы: место, имя, своё время, отрыв от победителя, лучший круг. */
export interface FinalRow {
  id: string;
  me: boolean;
  color: string;
  cells: string[];
}

export const FINAL_HEAD: readonly string[] = ["", "", "Час", "Відрив", "Краще коло"];

/** retired — игрок закончил заезд, не доехав: ни времени, ни рекорда у него нет. */
export function finalRows({ sim, teams, player }: RaceLike, retired = false): FinalRow[] {
  const leader = sim.order[0].race.finish;
  return sim.order.map((racer, i) => {
    const { finish, best } = racer.race;
    const team = teams[sim.racers.indexOf(racer)];
    const me = racer === player;
    const out = retired && me;
    return {
      id: racer.id,
      me,
      color: cssColor(team.color),
      cells: [
        // Кто ещё едет, места пока не получил.
        finish === null && !out ? "–" : `${i + 1}`,
        team.name,
        out ? "DNF" : finish === null ? "ще їде" : formatTime(finish),
        finish === null || leader === null || i === 0 ? "" : formatGapMs(toMs(finish), toMs(leader)),
        best === null || out ? "–" : formatTime(best),
      ],
    };
  });
}
