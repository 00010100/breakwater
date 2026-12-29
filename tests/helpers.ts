import { Driver, type DriverOptions } from "../src/game/ai/driver";
import { SHERSHEN } from "../src/game/content/cars";
import { TERMINAL_07 } from "../src/game/content/terminal07";
import { Simulation } from "../src/game/sim/sim";
import { buildTrack } from "../src/game/sim/track";
import { type Commands, createCommands } from "../src/game/sim/types";

export const track = buildTrack(TERMINAL_07);
export const newSim = () => new Simulation(track, SHERSHEN);

/**
 * Водитель с кнопками: руль только «влево / прямо / вправо», команды
 * доходят с задержкой реакции. Ближе к человеку, чем точный автопилот.
 */
export const throughButtons = (reactionMs: number) => {
  const queue: Commands[] = [];
  const delay = Math.round((reactionMs / 1000) * 60);
  return (cmd: Commands): Commands => {
    queue.push({ ...cmd, steer: Math.abs(cmd.steer) < 0.25 ? 0 : Math.sign(cmd.steer) });
    return queue.length > delay ? queue.shift()! : createCommands();
  };
};

export function driveLaps(
  laps: number,
  options: Partial<DriverOptions> = {},
  filter: (cmd: Commands) => Commands = (c) => c,
  onStep?: (sim: Simulation) => void,
): Simulation {
  const sim = newSim();
  const driver = new Driver(track, SHERSHEN, options);
  const cmd = createCommands();
  while (sim.race.laps.length < laps && sim.time < laps * 70) {
    driver.drive(sim.car, sim.location, cmd);
    sim.step(filter(cmd));
    onStep?.(sim);
  }
  return sim;
}
