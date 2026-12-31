import { DRIFT } from "../game/content/drift";
import type { DriftSpot } from "../game/content/driftSpots";
import type { CarDef } from "../game/content/cars";
import type { PaintId } from "../game/content/paints";
import type { DriftNote } from "../game/sim/drift";
import { SIM_DT } from "../game/sim/sim";
import type { Track } from "../game/sim/track";
import type { Commands } from "../game/sim/types";
import { Trial } from "../game/trial";
import { decimal } from "./ui/words";

/** За сколько метров до поворота начинается попытка: хватает разогнаться и прочитать подсказку. */
const RUN_UP = 105;
/** Столько метров после поворота решаем, вышло или нет. */
const RUN_OUT = 26;
/** Подсказка «сейчас» загорается за столько метров до места входа и держится столько после. */
const NOW = { before: 6, after: 22 };
/** Тормоз раньше этого — ещё не попытка, а обычное торможение, метры до места входа. */
const TRY = 40;
/** Разбор висит столько секунд, потом новая попытка. */
const READ_SECONDS = 3.2;
const COUNTDOWN = 1;

const WHY: Record<Exclude<DriftNote, "go" | "won" | "early">, string> = {
  short: `Гальмо надто коротке: потримай ${decimal(DRIFT.tap[0])}–${decimal(DRIFT.tap[1])} с`,
  long: `Гальмо довше за ${decimal(DRIFT.tap[1])} с: машина просто сповільнилась`,
  slow: `Замало швидкості: потрібно від ${Math.round(DRIFT.speed * 3.6)} км/год`,
  wheel: "Спершу поверни кермо в поворот, потім натисни гальмо",
  straight: "Зарано: тут ще пряма. Дочекайся, поки дорога загнеться",
  spun: "Завеликий кут, машину розвернуло. Попусти кермо",
  counter: "Кермо пішло в інший бік, і занос зірвався",
  weak: "Машина не зірвалась. Поверни кермо сильніше",
  rough: "Зачепив борт, і накопичене згоріло",
};

/** После этого в той же дуге занос уже не собрать. */
const LOST: ReadonlySet<DriftNote> = new Set<DriftNote>(["spun", "counter", "weak", "rough", "early"]);

export interface LessonWord {
  text: string;
  tone: "" | "good" | "warn";
}

/**
 * Учебный поворот: одна машина раз за разом подъезжает к одной дуге. До неё
 * говорим, что делать, после — почему вышло или не вышло. Чем рулят, кнопками,
 * стиком или клавишами, уроку всё равно: он смотрит на саму машину.
 */
export class DriftLesson {
  readonly race: Trial;
  readonly record = null;
  readonly rival = null;
  readonly ghostCar = null;
  /** Что показать сейчас. */
  word: LessonWord = { text: "", tone: "" };
  /** Машину только что вернули к началу. */
  restarted = false;
  private readonly spot: DriftSpot;
  private why: DriftNote | null = null;
  private slid = 0;
  private level = 0;
  /** Сколько ещё секунд висит разбор. 0 — идёт попытка. */
  private reading = 0;

  constructor(track: Track, car: CarDef, paint: PaintId, spot: DriftSpot) {
    this.spot = spot;
    this.race = new Trial(track, car, { from: { at: track.main.wrap(spot.at - RUN_UP), offset: 0 }, countdown: COUNTDOWN, drift: true });
    this.race.choosePaint(paint);
    this.speak();
  }

  ghostAt(): null {
    return null;
  }

  step(commands: Commands): void {
    this.restarted = false;
    const { race } = this;
    race.step(commands);
    if (this.reading > 0) {
      this.reading -= SIM_DT;
      if (this.reading <= 0) this.again();
      return;
    }
    const { drift } = race.player;
    if (drift.note === "go") [this.slid, this.level] = [0, 0];
    if (drift.sliding) [this.slid, this.level] = [drift.time, drift.level];
    // Первая ошибка важнее следующих: дальше игрок уже исправляет её.
    if (this.left < TRY && drift.note !== null && drift.note !== "go" && (this.why === null || drift.note === "won")) this.why = drift.note;
    // Занос сорвался — говорим сразу. Неудачный вход ещё можно повторить в этой же дуге.
    if (this.why === "won" || this.passed || (drift.note !== null && LOST.has(drift.note))) return this.judge();
    this.speak();
  }

  /** Поставить машину к началу поворота. */
  again(): void {
    this.race.restart();
    [this.why, this.slid, this.level, this.reading] = [null, 0, 0, 0];
    this.restarted = true;
    this.speak();
  }

  dispose(): void {
    this.race.sim.dispose();
  }

  /** Сколько метров до места входа. Меньше нуля — уже проехали. */
  private get left(): number {
    const { main } = this.race.sim.track;
    const gone = main.wrap(this.race.player.location.progress - main.wrap(this.spot.at - RUN_UP));
    // Сразу после старта машина чуть позади точки отсчёта.
    return RUN_UP - (gone > main.length / 2 ? gone - main.length : gone);
  }

  private get passed(): boolean {
    return this.left < this.spot.at - this.spot.to - RUN_OUT;
  }

  private judge(): void {
    this.reading = READ_SECONDS;
    const [first, second] = DRIFT.stages;
    const slid = `${decimal(this.slid)} с`;
    if (this.why === "won") {
      this.word = this.level >= 2
        ? { text: `Ідеальний дрифт! Ковзав ${slid}`, tone: "good" }
        : { text: `Є прискорення! Ковзав ${slid}, на друге треба ${decimal(second.hold)} с`, tone: "good" };
    } else if (this.why === "early") this.word = { text: `Зарано вирівняв: ковзав ${slid}, треба від ${decimal(first.hold)} с`, tone: "warn" };
    else this.word = { text: this.why === null || this.why === "go" ? "Гальма не було. Поверни кермо, коротко натисни гальмо і кермуй далі" : WHY[this.why], tone: "warn" };
  }

  private speak(): void {
    const { drift } = this.race.player;
    const side = this.spot.way > 0 ? "праворуч" : "ліворуч";
    if (drift.sliding) this.word = drift.level >= 2 ? { text: "Вирівнюй!", tone: "good" } : { text: drift.level === 1 ? "Перше прискорення є, тримай далі" : "Тримай кермо в поворот", tone: "" };
    else if (this.left < NOW.before && this.left > -NOW.after) this.word = { text: `Зараз: кермо ${side} і коротко гальмо`, tone: "good" };
    else this.word = { text: `Попереду поворот ${side}. Кермо в поворот, коротко гальмо, тримай кермо`, tone: "" };
  }
}
