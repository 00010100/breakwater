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

/** Ящик-ориентир рядом с трассой. Только картинка, без столкновений. */
export interface PropDef {
  kind: "container" | "warehouse" | "crane";
  x: number;
  y: number;
  /** Поворот длинной стороны от оси x против часовой стрелки, радианы. */
  angle: number;
}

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
  /** Участок, где справа от дороги вода: метры начала и конца, запас суши за бортом. */
  shore: { from: number; to: number; margin: number };
  props: readonly PropDef[];
}
