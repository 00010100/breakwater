import type { CameraSubject } from "./camera";
import { Spring } from "./roadFollow";

/** Скорость так за кадр не меняется даже от удара: машину переставили, м/с. */
const JUMP = 40;
/** Жёсткость, 1/с. В повороте точка отходит от машины на пару десятков сантиметров, при сильном ударе — на полметра. */
const RATE = 8;

/**
 * Точка, привязанная к машине. На ровном ходу она стоит точно на ней, сколько
 * бы машина ни ехала. Скорость точки меняется мягко, поэтому удар о борт и
 * толчок не дёргают кадр: за треть секунды он догоняет машину сам.
 */
export class CarHold {
  x = 0;
  y = 0;
  private lastX = 0;
  private lastY = 0;
  private vx = 0;
  private vy = 0;
  /** Насколько точка сейчас не там, где машина, метры. */
  private readonly dx = new Spring(RATE);
  private readonly dy = new Spring(RATE);

  snap({ x, y, vx, vy }: CameraSubject): void {
    this.dx.settle();
    this.dy.settle();
    Object.assign(this, { x, y, vx, vy, lastX: x, lastY: y });
  }

  update(car: CameraSubject, seconds: number): void {
    const { dx, dy } = this;
    const [stepX, stepY] = [car.x - this.lastX, car.y - this.lastY];
    // Картинка замерла, а машина по-прежнему на ходу: это пауза, а не остановка.
    if (stepX === 0 && stepY === 0 && Math.hypot(car.vx, car.vy) > 1) return;
    // Скорость берём с экрана: на слабом телефоне игра может идти медленнее часов.
    const [vx, vy] = [stepX / seconds, stepY / seconds];
    if (seconds > 0 && Math.hypot(vx - this.vx, vy - this.vy) < JUMP) {
      // Скорость пружины — разница скоростей, поэтому на ровном ходу отставания нет.
      dx.speed += this.vx - vx;
      dy.speed += this.vy - vy;
      Object.assign(this, { vx, vy });
    } else {
      dx.value -= stepX - this.vx * seconds;
      dy.value -= stepY - this.vy * seconds;
    }
    dx.relax(seconds);
    dy.relax(seconds);
    this.x = car.x + dx.value;
    this.y = car.y + dy.value;
    this.lastX = car.x;
    this.lastY = car.y;
  }
}
