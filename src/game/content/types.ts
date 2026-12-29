// Описание трассы. Единицы — метры. Координаты симуляции: x вправо, y вверх на карте.

export interface TrackPoint {
  x: number;
  y: number;
  /** Полная ширина дороги в этой точке. */
  width: number;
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
    /** Жёлтая разметка на бетоне: рамка со штриховкой. */
    | { kind: "bay"; length: number; width: number }
  );

/** Место на стартовой решётке: метры от финиша (минус — до линии) и сдвиг вправо. */
export interface GridSlot {
  at: number;
  offset: number;
}

export interface TrackDef {
  id: string;
  name: string;
  /** Замкнутая центральная линия. Первая точка — линия финиша. */
  points: readonly TrackPoint[];
  branches: readonly BranchDef[];
  /** Обязательные ворота по порядку, метры. Первые (0) — финиш. */
  gates: readonly number[];
  strips: readonly ChargeStripDef[];
  /** Стартовая решётка от первого места к последнему. */
  grid: readonly GridSlot[];
  sections: readonly SectionDef[];
  /**
   * Участок, где справа от дороги вода: метры начала и конца, запас суши за
   * бортом и точки берега дальше, где он уходит от трассы.
   */
  shore: { from: number; to: number; margin: number; beyond: readonly { x: number; y: number }[] };
  props: readonly PropDef[];
}
