import { type CarId, carOf } from "../game/content/cars";
import { type PaintId, PAINTS, paintOf } from "../game/content/paints";
import type { TrackId } from "../game/content/tracks";
import { type CarLevels, tuneCar } from "../game/content/upgrades";
import type { GhostCar } from "../game/render/raceView";
import { SIM_DT } from "../game/sim/sim";
import type { Commands } from "../game/sim/types";
import { Trial } from "../game/trial";
import { Ghost, type GhostPose } from "../online/ghost";
import { fromBase64, InputTape } from "../online/inputs";
import type { GhostData } from "../online/protocol";
import type { TrialRecord } from "./online/duels";
import type { TrackKit } from "./tracks";

/** С кем сравниваем время в испытании: призрак и его время на воротах. */
export interface Rival {
  name: string;
  color: number;
  splits: readonly number[];
}

/** На чём и где едем испытание. */
export interface TrialTerms {
  track: TrackId;
  car: CarId;
  levels: CarLevels;
}

/** Заезд на время: запись нажатий, призрак соперника и итог. */
export class TrialRide {
  readonly race: Trial;
  /** За кем едем. null — одни. */
  readonly rival: (Rival & GhostData) | null;
  /** Проеханный заезд. null — ещё едем. */
  record: TrialRecord | null = null;
  private readonly ghost: Ghost | null;
  private readonly tape = new InputTape();
  private readonly terms: TrialTerms;
  private readonly paint: PaintId;

  constructor({ track, routes }: TrackKit, terms: TrialTerms, paint: PaintId, ghost: GhostData | null) {
    this.terms = terms;
    this.paint = paint;
    this.race = new Trial(track, tuneCar(carOf(terms.car), terms.levels), routes);
    this.race.choosePaint(paint);
    this.ghost = ghost && new Ghost(fromBase64(ghost.points));
    // Призрак того же цвета, что и игрок, берёт соседний: на карте их не спутать.
    const other = PAINTS.find((p) => p.id !== paint)!;
    this.rival = ghost && {
      ...ghost,
      name: ghost.me ? "Твій привид" : ghost.name,
      color: (ghost.paint === paint ? other : paintOf(ghost.paint)).color,
    };
  }

  step(commands: Commands): void {
    const { race, terms, paint, tape } = this;
    if (!this.record) tape.push(commands);
    race.step(commands);
    const { finish, best } = race.player.race;
    if (this.record || finish === null) return;
    this.record = { ...terms, paint, time: finish, best: best!, inputs: tape.encode() };
  }

  /** Где призрак в этом кадре. alpha — доля такта, как у машин. */
  ghostAt(alpha: number): GhostPose | null {
    const { sim, player } = this.race;
    return this.ghost?.at(sim.countdown > 0 ? 0 : player.race.time - (1 - alpha) * SIM_DT) ?? null;
  }

  get ghostCar(): GhostCar | null {
    return this.rival && { car: this.terms.car, color: this.rival.color, pose: null };
  }

  dispose(): void {
    this.race.sim.dispose();
  }
}
