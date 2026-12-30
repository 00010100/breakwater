/** Прямоугольник или точка на экране: доли ширины и высоты от левого верхнего угла. */
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export interface Spot {
  x: number;
  y: number;
}

/** Где то, что нарисовано в сцене, оказалось на экране. */
export interface ScreenView {
  /** Прямоугольник вокруг машины. null — она за кадром. */
  boxOf(car: number): Box | null;
  /** Точка сцены на высоте h метров. null — позади камеры. */
  spot(x: number, y: number, h: number): Spot | null;
}

/** Сцены ещё нет. */
export const NO_SCREEN: ScreenView = { boxOf: () => null, spot: () => null };

/** Телефон: значки поверх заезда мельче. */
export const coarse = (): boolean => typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
