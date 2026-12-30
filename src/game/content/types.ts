import type { ItemId } from "./items";

// Описание трассы. Единицы — метры. Координаты симуляции: x вправо, y вверх на карте.

export interface TrackPoint {
  x: number;
  y: number;
  /** Полная ширина от борта до борта в этой точке. */
  width: number;
  /** Сколько из неё с каждого края занимает грунтовая обочина. По умолчанию её нет. */
  verge?: number;
}

/** Вторая ветка развилки. Начало и конец лежат на центральной линии. */
export interface BranchDef {
  id: string;
  /** Метр центральной линии, где ветка отходит. */
  from: number;
  /** Метр центральной линии, где ветка вливается обратно. */
  to: number;
  /** Точки между началом и концом. */
  points: readonly TrackPoint[];
}

/** Полоса подзарядки: даёт заряд один раз за круг. */
export interface ChargeStripDef {
  id: string;
  /** "main" или id ветки. */
  path: string;
  from: number;
  to: number;
  /** Середина полосы: расстояние вправо от центральной линии. */
  offset: number;
  width: number;
}

/** Место, где лежит предмет. */
export interface PickupDef {
  /** "main" или id ветки. */
  path: string;
  at: number;
  /** Расстояние вправо от середины этого пути. */
  offset: number;
  /** Что здесь лежит на первом круге, на втором и дальше по очереди. Для всех машин одинаково. */
  items: readonly ItemId[];
  /** Знак на асфальте заранее, на главном пути: что лежит на этой ветке. */
  sign?: { at: number; offset: number };
}

/** Из группы машина берёт за круг один предмет. Экземпляр у каждой машины свой. */
export interface PickupGroupDef {
  id: string;
  spots: readonly PickupDef[];
}

export interface SectionDef {
  name: string;
  from: number;
  to: number;
}

/** Где стоит предмет окружения. angle — поворот длинной стороны от оси x против часовой стрелки, радианы. */
interface Placed {
  x: number;
  y: number;
  angle: number;
}

/** Окружение трассы. Только картинка, без столкновений. */
export type PropDef = Placed &
  (
    | { kind: "container"; color: number }
    /** Площадка контейнеров: сколько вдоль, поперёк и до скольких этажей. */
    | { kind: "yard"; cols: number; rows: number; levels: number; seed: number }
    | { kind: "warehouse"; length: number; width: number; height: number; color: number; number: number }
    /** Козловой кран над площадкой. */
    | { kind: "crane"; span: number }
    /** Причальный кран: стрела смотрит вправо от angle, то есть к воде. */
    | { kind: "quay-crane"; reach: number }
    | { kind: "ship"; length: number; beam: number; color: number; seed: number }
    | { kind: "mast" }
    | { kind: "crates"; seed: number }
    | { kind: "truck"; cab: number; load: number }
    | { kind: "forklift" }
    /** Волнорез с маяком на дальнем конце. */
    | { kind: "mole"; length: number }
    /** Сухой док: котлован с уступами, внутри судно на кильблоках. */
    | { kind: "basin"; length: number; width: number; depth: number; ship: { length: number; beam: number; color: number; seed: number } | null }
    /** Жёлтая разметка на бетоне: рамка со штриховкой. */
    | { kind: "bay"; length: number; width: number }
    // Карьер.
    /** Дробилка: приёмный бункер, корпус и транспортёр. */
    | { kind: "crusher" }
    /** Наклонный транспортёр с кучей под верхним концом. */
    | { kind: "conveyor"; length: number }
    | { kind: "excavator" }
    | { kind: "dumper"; loaded: boolean }
    /** Штабель распиленного белого камня. */
    | { kind: "blocks"; cols: number; rows: number; seed: number }
    | { kind: "heap"; radius: number; color: number }
  );

/** Место на стартовой решётке: метры от финиша (минус — до линии) и сдвиг вправо. */
export interface GridSlot {
  at: number;
  offset: number;
}

export interface TrackDef {
  id: string;
  name: string;
  /** Покрытие для экрана выбора гонки. */
  surface: string;
  /** Из чего собрано окружение. */
  theme: "port" | "quarry";
  /** Замкнутая центральная линия. Первая точка — линия финиша. */
  points: readonly TrackPoint[];
  branches: readonly BranchDef[];
  /** Обязательные ворота по порядку, метры. Первые (0) — финиш. */
  gates: readonly number[];
  strips: readonly ChargeStripDef[];
  /** Предметы третьего слота. В испытаниях их нет. */
  pickups: readonly PickupGroupDef[];
  /** Стартовая решётка от первого места к последнему. */
  grid: readonly GridSlot[];
  sections: readonly SectionDef[];
  /**
   * Участок, где справа от дороги вода: метры начала и конца, запас суши за
   * бортом и точки берега дальше, где он уходит от трассы. Без него воды нет.
   */
  shore?: { from: number; to: number; margin: number; beyond: readonly { x: number; y: number }[] };
  /** Метры главного пути, где на дороге нарисованы стрелки. */
  arrows: readonly number[];
  props: readonly PropDef[];
}
