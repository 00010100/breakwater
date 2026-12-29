import type { Route } from "../ai/route";
import type { Track } from "../sim/track";
import type { PortMaterials } from "./materials";
import { PortWorld } from "./portWorld";
import type { World } from "./world";

/**
 * Окружение по теме трассы. Порт нужен сразу и гаражу, поэтому лежит в главном
 * файле, карьер загружается, когда его выбрали.
 */
export async function buildWorld(track: Track, routes: readonly Route[], materials: PortMaterials): Promise<World> {
  if (track.def.theme === "quarry") {
    const { QuarryWorld } = await import("./quarryWorld");
    return new QuarryWorld(track, routes, materials);
  }
  return new PortWorld(track, routes, materials);
}
