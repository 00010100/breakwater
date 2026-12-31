import { CUP_ID, type Profile } from "../app/profile";
import { CARS, type CarId } from "../game/content/cars";
import { type CupId, CUPS } from "../game/content/cups";
import { LIVERIES, type LiveryId, type PaintId, PAINTS } from "../game/content/paints";
import { type LevelId, LEVELS } from "../game/content/rivals";
import { type TrackId, TRACKS } from "../game/content/tracks";
import { PART_IDS, type PartId } from "../game/content/upgrades";
import { MODULE_IDS, type ModuleId } from "../game/content/weapons";

/**
 * Всё, что игрок может сам сделать с профилем. Наград здесь нет: их сервер
 * начисляет только за проверенную гонку. Денег и уровней в действии тоже нет,
 * цену и последствия считает тот, кто его выполняет.
 */
export type Op =
  | { type: "chooseCar"; car: CarId }
  | { type: "buyCar"; car: CarId }
  | { type: "upgradePart"; part: PartId }
  | { type: "fit"; module: ModuleId }
  | { type: "buyModule"; module: ModuleId }
  | { type: "upgradeModule"; module: ModuleId }
  | { type: "setAlt"; module: ModuleId; alt: boolean }
  | { type: "choosePaint"; paint: PaintId }
  | { type: "chooseLivery"; livery: LiveryId }
  | { type: "chooseTrack"; track: TrackId }
  | { type: "chooseLevel"; level: LevelId }
  | { type: "choosePack"; pack: CupId }
  | { type: "dropCup"; pack: CupId }
  /** Итоги кубка просмотрены. */
  | { type: "seeCup"; cup: string }
  | { type: "reset" };

const ids = (list: readonly { id: string }[]): readonly string[] => list.map((x) => x.id);
/** Какое поле нужно действию и что в нём бывает. */
const FIELD: Record<Op["type"], readonly [string, readonly string[]] | null> = {
  chooseCar: ["car", ids(CARS)],
  buyCar: ["car", ids(CARS)],
  upgradePart: ["part", PART_IDS],
  fit: ["module", MODULE_IDS],
  buyModule: ["module", MODULE_IDS],
  upgradeModule: ["module", MODULE_IDS],
  setAlt: ["module", MODULE_IDS],
  choosePaint: ["paint", ids(PAINTS)],
  chooseLivery: ["livery", ids(LIVERIES)],
  chooseTrack: ["track", ids(TRACKS)],
  chooseLevel: ["level", ids(LEVELS)],
  choosePack: ["pack", ids(CUPS)],
  dropCup: ["pack", ids(CUPS)],
  seeCup: null,
  reset: null,
};

/** Действие из сети. Лишние поля отбрасываются, неизвестное действие — null. */
export function parseOp(raw: unknown): Op | null {
  if (typeof raw !== "object" || raw === null) return null;
  const from = raw as Record<string, unknown>;
  if (typeof from.type !== "string" || !Object.hasOwn(FIELD, from.type)) return null;
  const type = from.type as Op["type"];
  const field = FIELD[type];
  const op: Record<string, unknown> = { type };
  if (field) {
    const [name, allowed] = field;
    if (!allowed.includes(from[name] as string)) return null;
    op[name] = from[name];
  }
  if (type === "seeCup") {
    if (typeof from.cup !== "string" || !CUP_ID.test(from.cup)) return null;
    op.cup = from.cup;
  }
  if (type === "setAlt") {
    if (typeof from.alt !== "boolean") return null;
    op.alt = from.alt;
  }
  return op as Op;
}

/** Выполнить действие. false — нельзя: не хватает денег, не куплено, уровень последний. */
export function applyOp(profile: Profile, op: Op): boolean {
  switch (op.type) {
    case "chooseCar":
      return profile.chooseCar(op.car);
    case "buyCar":
      return profile.buyCar(op.car);
    case "upgradePart":
      return profile.upgradePart(op.part);
    case "fit":
      return profile.fit(op.module);
    case "buyModule":
      return profile.buyModule(op.module);
    case "upgradeModule":
      return profile.upgradeModule(op.module);
    case "setAlt":
      return profile.setAlt(op.module, op.alt);
    case "chooseLivery":
      return profile.chooseLivery(op.livery);
    case "choosePaint":
      profile.choosePaint(op.paint);
      return true;
    case "chooseTrack":
      profile.chooseTrack(op.track);
      return true;
    case "chooseLevel":
      profile.chooseLevel(op.level);
      return true;
    case "choosePack":
      profile.choosePack(op.pack);
      return true;
    case "dropCup":
      profile.dropCup(op.pack);
      return true;
    case "seeCup":
      return profile.seeCup(op.cup);
    case "reset":
      profile.reset();
      return true;
  }
}
