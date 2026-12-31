import { BUKSYR, type CarDef, type CarId, KASHALOT, SHERSHEN, SKAT } from "../../game/content/cars";
import { ALT_COOLDOWN, type CarLevels, type Level, loadoutOf, type PartId, recoverSeconds, sprintSeconds, tuneCar } from "../../game/content/upgrades";
import { type ItemId, ITEMS } from "../../game/content/items";
import { isFront, type ModuleId, ROCKET, SHOTGUN, TRAPS } from "../../game/content/weapons";
import { atCars, type Feats, type Shots } from "../../game/shots";
import type { LapLine, Void } from "../../online/laps";
import { formatMs } from "./format";
import type { IconName } from "./icons";

// Названия и пояснения для гаража. Числа берутся из тех же данных, что и в заезде.

export const decimal = (x: number, digits = 1): string => x.toFixed(digits).replace(".", ",");

const percent = (share: number): number => Math.round(share * 100);

export const MODULE_NAME: Record<ModuleId, string> = { rocket: "Ракета", shotgun: "Дробовик", oil: "Мастило", mine: "Міна" };

export const MODULE_TEXT: Record<ModuleId, string> = {
  rocket: `Летить прямо до ${ROCKET.range} м, знімає ${ROCKET.damage} броні. Цілі не потребує.`,
  shotgun: `${SHOTGUN.pellets} заряди віялом на ${SHOTGUN.range} м, по ${SHOTGUN.damage} броні кожен. Впритул сильніший.`,
  oil: `Слизька пляма. Знімає ${percent(1 - TRAPS.oil.drag.keep)} % швидкості й уводить ніс, у повороті зносить. Залишається до кінця заїзду.`,
  mine: `Спрацьовує одразу за бампером: знімає ${TRAPS.mine.damage} броні й ${percent(1 - TRAPS.mine.drag.keep)} % швидкості. Чужу ракету збиває. Залишається до кінця заїзду.`,
};

/** Счёт переднего модуля за заезд одной строкой. */
export function shotsText(front: ModuleId, shots: Shots): string {
  const { fired, hit, blocked, caught, swatted, breached, damage, crates } = shots;
  if (fired === 0) return "";
  const loot = crates > 0 ? `Ящиків збито: ${crates}` : "";
  const aimed = atCars(shots);
  if (aimed === 0) return loot;
  const some = (n: number, text: string) => (n > 0 ? ` · ${text} ${n}` : "");
  const held = some(blocked, "у захист") + some(caught, "збито мінами") + some(swatted, "збито хвилею");
  return `${front === "rocket" ? "Ракети" : "Дробовик"}: пострілів ${aimed} · влучань ${hit} (${percent(hit / aimed)} %)${held} · пробоїв ${breached} · знято ${Math.round(damage)} броні${loot && ` · ${loot}`}`;
}

const VOID_TEXT: Record<Void, string> = { alone: "поза заліком: суперники вже фінішували" };

/** Круги заезда по порядку и почему какой-то не в счёт. */
export function lapsText(laps: readonly LapLine[]): string {
  if (laps.length === 0) return "";
  return `Кола: ${laps
    .map(({ time, void: why, returns }) => {
      const notes = [why && VOID_TEXT[why], returns > 0 && `повернень на трасу: ${returns}`].filter(Boolean).join(", ");
      return formatMs(time) + (notes ? ` (${notes})` : "");
    })
    .join(" · ")}`;
}

/** Подробности заезда строками: перехваты, ловушки, ящики. */
export function featsText({ intercepts, mines, oils, swept, swats, items, picked, used, dumped }: Feats): string[] {
  const count = new Map<ItemId, number>();
  for (const id of picked) count.set(id, (count.get(id) ?? 0) + 1);
  // «ЕМІ» — сокращение, остальное в середине строки пишется с маленькой буквы.
  const word = (name: string) => (name === name.toUpperCase() ? name : name.toLowerCase());
  const list = [...count].map(([id, n]) => word(ITEM_NAME[id]) + (n > 1 ? ` ×${n}` : "")).join(", ");
  return [
    `Пастки: на твоїх мінах ${mines} · на мастилі ${oils} · ракет збито міною ${intercepts}`,
    `Ящики: підібрано ${picked.length} · застосовано ${used} · викинуто ${dumped}${items > 0 ? ` · влучань предметами ${items}` : ""}`,
    ...(swept + swats > 0 ? [`Хвиля: відкинуто машин ${swept} · збито ракет ${swats}`] : []),
    ...(list ? [`Дісталося: ${list}`] : []),
  ];
}

/** «116» и из чего она складывается: «100 + 16». Та же формула, что в заезде. */
export function armourText(def: CarDef, levels: CarLevels): { total: string; parts: string } {
  const { armour } = tuneCar(def, levels);
  return { total: String(armour), parts: armour === def.armour ? "" : `${def.armour} + ${armour - def.armour}` };
}

/** Предметы третьего слота. */
export const ITEM_NAME: Record<ItemId, string> = { nitro: "Нітро", shield: "Щит", impulse: "Хвиля", repair: "Ремкомплект", interceptor: "Перехоплювач", emp: "ЕМІ", frenzy: "Шаленство" };
export const ITEM_TEXT: Record<ItemId, string> = {
  nitro: `+${percent(ITEMS.nitro.top - 1)} % швидкості на ${decimal(ITEMS.nitro.seconds)} с`,
  shield: `Гасить одне влучання за ${ITEMS.shield.seconds} с`,
  impulse: `Зносить убік усіх ближче ${ITEMS.impulse.radius} м і збиває чужі ракети`,
  repair: `+${ITEMS.repair.armour} броні`,
  emp: `Сповільнює всіх суперників на ${decimal(ITEMS.emp.seconds)} с, зброя мовчить ${ITEMS.emp.lock} с`,
  frenzy: `+${percent(ITEMS.frenzy.top - 1)} % швидкості й жодного влучання ${decimal(ITEMS.frenzy.seconds)} с`,
  interceptor: `Сам шукає ціль попереду, знімає ${ITEMS.interceptor.damage} броні`,
};

/** Сменная настройка третьего уровня: название и чем она платит. */
export const ALT: Record<ModuleId, { name: string; text: string }> = {
  rocket: { name: "Далека", text: "260 м і швидша, але летить строго прямо" },
  shotgun: { name: "Купчаста", text: "18 м вузьким пучком" },
  oil: { name: "Широка", text: `пляма 4,8 м, але перезарядка +${Math.round(ALT_COOLDOWN * 100)} %` },
  mine: { name: "Перехоплення", text: `ловить ракети ширше, але перезарядка +${Math.round(ALT_COOLDOWN * 100)} %` },
};

/** Характер машины одной строкой. */
export const CAR_TEXT: Record<CarId, string> = {
  [SHERSHEN.id]: "Легка в поворотах, усього потроху",
  [SKAT.id]: "Найшвидша на довгих прямих",
  [BUKSYR.id]: "Ґрунтом їде майже як дорогою",
  [KASHALOT.id]: "Рве з місця, але довго гальмує",
};

export const PART_NAME: Record<PartId, string> = { engine: "Двигун", tyres: "Шини", hull: "Кузов" };
export const PART_ICON: Record<PartId, IconName> = { engine: "engine", tyres: "tyres", hull: "shield" };

const ROMAN = ["", "I", "II", "III"] as const;
export const roman = (level: number): string => ROMAN[level];

const change = (name: string, now: string, next: string | null, unit: string): string =>
  `${name} ${now}${next === null || next === now ? "" : ` › ${next}`}${unit}`;

/** Что даёт деталь сейчас и что даст следующий шаг. */
export function partEffect(def: CarDef, levels: CarLevels, part: PartId): string {
  const now = tuneCar(def, levels);
  const next = levels[part] < 3 ? tuneCar(def, { ...levels, [part]: levels[part] + 1 }) : null;
  const of = (f: (d: CarDef) => string): [string, string | null] => [f(now), next && f(next)];
  if (part === "engine") return change("0–80:", ...of((d) => decimal(sprintSeconds(d), 2)), " с");
  if (part === "tyres") return change("Занос", ...of((d) => decimal(recoverSeconds(d), 2)), " с");
  return change("Броня", ...of((d) => String(d.armour)), "");
}

/** Что даёт модуль сейчас и что даст следующий шаг. */
export function moduleEffect(id: ModuleId, level: Level): string {
  const cooldown = (at: Level): string => {
    const states = { [id]: { level: at, alt: false } };
    const { front, rear } = loadoutOf(isFront(id) ? id : "rocket", isFront(id) ? "oil" : id, states);
    return decimal((isFront(id) ? front : rear).cooldown, 2);
  };
  if (level === 1) return change("Перезарядка", cooldown(1), cooldown(2), " с");
  if (level === 2) return `Далі: ${ALT[id].name.toLowerCase()}, ${ALT[id].text}`;
  return `Перезарядка ${cooldown(3)} с`;
}
