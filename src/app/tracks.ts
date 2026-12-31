import { buildRoutes, type Route } from "../game/ai/route";
import { type TrackId, trackInfo } from "../game/content/tracks";
import { buildTrack, type Track } from "../game/sim/track";

/** Готовая трасса: дорога и линии ботов. Считаются один раз за запуск. */
export interface TrackKit {
  track: Track;
  routes: readonly Route[];
}

/** Загруженные трассы. Файл трассы приходит из сети при первой просьбе. */
export class TrackShelf {
  private readonly kits = new Map<TrackId, TrackKit>();
  private readonly waiting = new Map<TrackId, Promise<TrackKit>>();

  /** Уже загруженная трасса, иначе undefined. */
  ready(id: TrackId): TrackKit | undefined {
    return this.kits.get(id);
  }

  /** После неудачи просьбу можно повторить: провал не запоминается. */
  get(id: TrackId): Promise<TrackKit> {
    let task = this.waiting.get(id);
    if (!task) {
      task = trackInfo(id)
        .load()
        .then((def) => {
          const track = buildTrack(def);
          const kit = { track, routes: buildRoutes(track) };
          this.kits.set(id, kit);
          return kit;
        });
      this.waiting.set(id, task);
      task.catch(() => this.waiting.delete(id));
    }
    return task;
  }
}
