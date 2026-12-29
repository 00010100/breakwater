import { GameAudio } from "../game/audio/sound";
import { type CarId, carOf } from "../game/content/cars";
import { PRICES } from "../game/content/economy";
import { type LiveryId, type PaintId, paintOf } from "../game/content/paints";
import { RIVALS } from "../game/content/rivals";
import { type TrackId, trackInfo, TRACKS } from "../game/content/tracks";
import type { PartId } from "../game/content/upgrades";
import { isFront, type ModuleId } from "../game/content/weapons";
import { LAPS, Match } from "../game/match";
import { nextCamera } from "../game/render/camera";
import type { RaceView } from "../game/render/raceView";
import { GameRenderer } from "../game/render/scene";
import { buildWorld } from "../game/render/worlds";
import { FixedStepLoop } from "../game/sim/loop";
import { cloneCar } from "../game/sim/sim";
import type { CarState } from "../game/sim/types";
import { createCommands } from "../game/sim/types";
import { FpsCounter } from "./fps";
import { BrowserInput } from "./platform/input";
import { browserStore } from "./platform/storage";
import { Profile } from "./profile";
import { FrameWatch } from "./quality";
import { RaceBook } from "./raceBook";
import { type Place, Session } from "./session";
import { loadSettings, type Quality, saveSettings } from "./settings";
import { TrackShelf } from "./tracks";
import { carBeside, type GarageTab } from "./ui/garage";
import type { Mode } from "./ui/home";
import { Hud } from "./ui/hud";
import { Menu, type MenuActions } from "./ui/menu";
import { Notice } from "./ui/notice";
import { Results } from "./ui/results";
import { CAMERA_NAME, Sheet } from "./ui/sheet";

const QUALITIES: readonly Quality[] = ["auto", "simple", "full"];
/** Столько первых заездов идут с подсказкой по кнопкам. */
const TEACH_RACES = 2;

/** Запуск игры: меню, гараж и заезды на одном canvas. Вызывать после загрузки физики. */
export function startApp(root: HTMLElement): void {
  const settings = loadSettings();
  // Профиль читает старые настройки, поэтому создаётся до их перезаписи.
  let profile = new Profile(browserStore(), settings.free);
  const session = new Session();
  const shelf = new TrackShelf();
  const book = new RaceBook();
  const renderer = new GameRenderer(root);
  const { garage } = renderer;
  const audio = new GameAudio(!settings.sound);
  const commands = createCommands();
  const watch = new FrameWatch();
  /** Собранный заезд: трасса, машины и сцена. */
  let stage: { track: TrackId; match: Match; view: RaceView } | null = null;
  /** Трасса, которую просили последней: её сцена и останется. */
  let wanted: TrackId = "";
  let mounting: Promise<void> | null = null;
  /** Ждём трассу под шторкой: кнопки и клавиши не работают. */
  let loading = false;
  /** Начатый кубок зовёт продолжить. */
  let mode: Mode = profile.cupRace > 0 ? "cup" : "single";
  /** Машина на подиуме. Может быть ещё не куплена. */
  let viewed: CarId = profile.data.car;
  let prev: CarState[] = [];
  /** Настройки открыты из меню. */
  let settingsOpen = false;
  /** Автоматика уже упростила графику. */
  let slow = false;

  const carsNow = (match: Match) => match.sim.racers.map((r) => cloneCar(r.car));
  const live = () => stage !== null && stage.match.sim.countdown === 0 && stage.match.player.race.finish === null;
  const nextTrack = (): TrackId => (mode === "cup" ? profile.cupTrack : profile.data.track);

  /** Собрать сцену заезда на трассе. Прежняя освобождается, машины и эффекты остаются. */
  const mount = (track: TrackId): Promise<void> => {
    if (stage?.track === track && wanted === track) return Promise.resolve();
    if (mounting && wanted === track) return mounting;
    wanted = track;
    const task = (async () => {
      const { track: road, routes } = await shelf.get(track);
      const world = await buildWorld(road, routes, renderer.materials);
      // Пока трасса грузилась, выбрали другую.
      if (wanted !== track) return world.dispose();
      const match = new Match(road, Date.now() % 1e6, profile.setup, routes);
      const view = renderer.loadRace(match, world, settings.camera);
      stage?.match.sim.dispose();
      stage = { track, match, view };
      match.choosePaint(profile.data.paint);
      view.dress(profile.data.livery);
      view.debug.group.visible = settings.debug;
      hud.bind(match);
      prev = carsNow(match);
    })();
    mounting = task.finally(() => {
      if (wanted === track) mounting = null;
    });
    // Провал заранее начатой загрузки не беда: её повторит старт заезда.
    mounting.catch(() => {
      if (wanted === track) wanted = stage?.track ?? "";
    });
    return mounting;
  };

  const go = (place: Place): void => {
    session.go(place);
    settingsOpen = false;
    root.dataset.place = place;
    menu.show(place);
    hud.show(place === "race");
    viewed = profile.data.car;
    menu.garage.picked = profile.data.front;
    if (place !== "race") {
      book.leave();
      audio.idle();
      garage.show(place === "home" ? "home" : shotOf(menu.garage.shown));
    }
    refresh();
  };

  /** Новый заезд на уже собранной трассе. */
  const begin = (): void => {
    if (!stage) return;
    const { track, match, view } = stage;
    match.choosePaint(profile.data.paint);
    match.equip(profile.setup);
    match.restart();
    view.dress(profile.data.livery);
    view.reset();
    prev = carsNow(match);
    book.open(profile, mode, track);
    input.clear();
    loop.reset();
    watch.reset();
    hud.reset(settings.races < TEACH_RACES, profile.setup.loadout);
    settings.races += 1;
    go("race");
  };

  const startRace = async (): Promise<void> => {
    if (loading) return;
    // Итог кубка закрывается до того, как спросим следующую трассу.
    book.leave();
    const track = nextTrack();
    if (stage?.track !== track || wanted !== track) {
      loading = true;
      notice.busy(`Готуємо трасу «${trackInfo(track).name}»…`);
      await painted();
      try {
        await mount(track);
      } catch (error) {
        console.error(error);
        notice.say("Не вдалося завантажити трасу. Перевір інтернет і спробуй ще раз.", "bad");
        go("home");
        return;
      } finally {
        loading = false;
        notice.busy(null);
      }
    }
    begin();
  };

  /** Покупка: звук и ответ, если денег не хватило. */
  const buy = (price: number | null, done: () => boolean, name: string): boolean => {
    if (price === null) return false;
    if (!done()) {
      notice.say(`Бракує кредитів: ${price - profile.data.credits}`, "bad");
      return false;
    }
    audio.play("coin", 0.8);
    if (name) notice.say(name, "good");
    return true;
  };

  /** Другой профиль или стёртый прогресс: всё показать заново. */
  const reload = (): void => {
    mode = profile.cupRace > 0 ? "cup" : "single";
    viewed = profile.data.car;
    menu.garage.picked = profile.data.front;
    refresh();
  };

  const actions = {
    race: () => void startRace(),
    onward: () => {
      const cup = mode === "cup";
      book.leave();
      if (cup && profile.cupRace === 0) go("home");
      else void startRace();
    },
    restart: () => {
      // Гонку кубка после финиша не переигрывают.
      if (stage && !book.final && !loading) begin();
    },
    home: () => go("home"),
    garage: () => {
      const from = session.place;
      go("garage");
      if (from === "race") garage.snap();
    },
    chooseMode(next: Mode): void {
      mode = next;
      refresh();
    },
    stepTrack(by: number): void {
      const at = TRACKS.findIndex((t) => t.id === profile.data.track);
      profile.chooseTrack(TRACKS[(at + by + TRACKS.length) % TRACKS.length].id);
      refresh();
    },
    dropCup(): void {
      profile.dropCup();
      refresh();
    },
    tab(tab: GarageTab): void {
      garage.show(shotOf(tab));
      refresh();
    },
    pickModule(id: ModuleId): void {
      menu.garage.picked = id;
      if (!profile.isFitted(id) && profile.fit(id)) audio.play("clank", 0.6);
      garage.show(isFront(id) ? "front" : "rear");
      refresh();
    },
    upgradeModule(id: ModuleId): void {
      const own = profile.module(id);
      if (own) buy(profile.modulePrice(id), () => profile.upgradeModule(id), "");
      else buy(PRICES.shotgun, () => profile.buyModule(id), "Дробовик твій і вже на даху");
      refresh();
    },
    toggleAlt(id: ModuleId): void {
      if (profile.setAlt(id, !profile.module(id)?.alt)) audio.play("clank", 0.6);
      refresh();
    },
    stepCar(by: number): void {
      viewed = carBeside(viewed, by);
      profile.chooseCar(viewed);
      audio.play("drop", 0.5);
      refresh();
    },
    buyCar(): void {
      buy(PRICES.car, () => profile.buyCar(viewed), `«${carOf(viewed).name}» твій`);
      refresh();
    },
    upgradePart(id: PartId): void {
      if (profile.ownsCar(viewed)) buy(profile.partPrice(id), () => profile.upgradePart(id), "");
      refresh();
    },
    choosePaint(paint: PaintId): void {
      if (paint !== profile.data.paint) audio.play("drop", 0.5);
      profile.choosePaint(paint);
      refresh();
    },
    chooseLivery(id: LiveryId): void {
      if (profile.chooseLivery(id)) audio.play("drop", 0.5);
      else notice.say("Цю ліврею дають за перемогу в кубку");
      refresh();
    },
    toggleFree(): void {
      settings.free = !settings.free;
      profile = new Profile(browserStore(), settings.free);
      reload();
      notice.say(settings.free ? "Усе відкрито. Нагороди й прогрес не змінюються." : "Звичайний прогрес повернуто");
    },
    resetProgress(): void {
      profile.reset();
      reload();
      notice.say("Прогрес стерто");
    },
    settings(): void {
      settingsOpen = true;
      refresh();
    },
    close(): void {
      settingsOpen = false;
      refresh();
    },
    pause(): void {
      if (loading || stage?.match.player.race.finish !== null) return;
      session.pause();
      input.clear();
      audio.idle();
      refresh();
    },
    resume(): void {
      session.unpause(live());
      input.clear();
      loop.reset();
      refresh();
    },
    toggleSound(): void {
      settings.sound = !settings.sound;
      audio.setMuted(!settings.sound);
      refresh();
    },
    toggleSteering(): void {
      settings.steering = settings.steering === "buttons" ? "drag" : "buttons";
      input.clear();
      input.mode = settings.steering;
      refresh();
    },
    nextCamera(): void {
      settings.camera = nextCamera(settings.camera);
      stage?.view.setCameraMode(settings.camera);
      hud.say(`Камера: ${CAMERA_NAME[settings.camera]}`, 1.6);
      refresh();
    },
    nextQuality(): void {
      settings.quality = QUALITIES[(QUALITIES.indexOf(settings.quality) + 1) % QUALITIES.length];
      slow = false;
      watch.reset();
      refresh();
    },
    toggleDebug(): void {
      settings.debug = !settings.debug;
      if (stage) stage.view.debug.group.visible = settings.debug;
      refresh();
    },
  } satisfies MenuActions & Record<string, unknown>;

  const cars = RIVALS.length + 1;
  const hud = new Hud(root, cars, actions.pause);
  const results = new Results(root, actions);
  const menu = new Menu(root, LAPS, shelf, actions);
  const sheet = new Sheet(root, actions);
  const notice = new Notice(root);
  const input = new BrowserInput(renderer.renderer.domElement, settings.steering, hud.weaponPads, hud.steerPads);

  /** Привести экран в соответствие с настройками и местом, где сейчас игрок. */
  function refresh(): void {
    menu.sync(profile, viewed, mode);
    hud.sync(settings);
    sheet.sync(settings);
    sheet.show(session, settingsOpen);
    const { paint, livery, front, rear } = profile.data;
    // Выбранный в гараже модуль видно на машине, даже если он ещё не куплен.
    const { picked, shown } = menu.garage;
    const tried = session.place === "garage" && shown === "weapons" ? picked : null;
    garage.setCar({
      car: viewed,
      color: paintOf(paint).color,
      design: livery,
      front: tried && isFront(tried) ? tried : front,
      trap: tried && !isFront(tried) ? tried : rear,
    });
    renderer.setSimple(settings.quality === "simple" || (settings.quality === "auto" && slow));
    const { right, bottom } = menu.insets(session.place);
    renderer.setInsets(right, bottom);
    saveSettings(settings);
  }

  const loop = new FixedStepLoop(() => {
    if (!stage) return;
    const { match, view: scene } = stage;
    prev = carsNow(match);
    input.read(commands);
    match.step(commands);
    match.sim.racers.forEach((racer, i) => {
      // Машину переставили: не тянуть кадр через полтрассы.
      if (racer.events.some((e) => e.type === "return")) prev[i] = cloneCar(racer.car);
    });
    const { player } = match;
    if (player.events.some((e) => e.type === "return")) {
      scene.debug.clear();
      scene.snapCamera();
    }
    scene.debug.record(player.car);
    hud.onEvents(player.events);
    scene.onEvents(match.sim.events);
    audio.onEvents(player.events, match.sim.events, player.car);
  });

  // Браузеры разрешают звук только в ответ на действие игрока. Какое именно
  // событие подойдёт, зависит от браузера, поэтому слушаем все.
  for (const type of ["pointerdown", "pointerup", "touchend", "keydown"]) {
    window.addEventListener(type, () => audio.unlock());
  }

  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (loading) return;
    const { place } = session;
    if (e.code === "KeyM") actions.toggleSound();
    if (place === "race") {
      if (e.code === "Escape") {
        if (session.paused) actions.resume();
        else actions.pause();
      }
      if (e.code === "KeyC") actions.nextCamera();
      if (e.code === "KeyF") actions.toggleDebug();
      if (e.code === "KeyT") actions.restart();
      if (e.code === "Enter") {
        if (session.paused) actions.resume();
        else results.press();
      }
      return;
    }
    if (e.code === "Escape") {
      if (settingsOpen) actions.close();
      else if (place === "garage") actions.home();
    }
    if (settingsOpen) return;
    if (e.code === "KeyX" && place === "garage") actions.pickModule(profile.data.rear === "oil" ? "mine" : "oil");
    if (e.code === "KeyG" && place === "home") actions.garage();
    // На кнопке Enter уже нажимает саму кнопку.
    if (e.code === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) actions.race();
  });

  // Машину в гараже можно повернуть пальцем или мышью.
  const canvas = renderer.renderer.domElement;
  let dragFrom: number | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (session.place !== "race") dragFrom = e.clientX;
  });
  window.addEventListener("pointermove", (e) => {
    if (dragFrom === null) return;
    garage.drag(e.clientX - dragFrom);
    dragFrom = e.clientX;
  });
  for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, () => (dragFrom = null));

  const measure = (): void => {
    session.setTall(window.innerHeight > window.innerWidth, live());
    if (!session.running) input.clear();
    renderer.resize();
    refresh();
  };
  window.addEventListener("resize", measure);

  const fps = new FpsCounter();
  let last = performance.now();
  document.addEventListener("visibilitychange", () => {
    // После возврата из фона сбрасываем накопленное время и ввод, заезд ждёт на паузе.
    input.clear();
    loop.reset();
    last = performance.now();
    if (document.hidden) {
      if (session.place === "race") actions.pause();
      audio.pause();
    } else audio.unlock();
  });

  measure();
  go("home");
  garage.snap();

  function frame(now: number): void {
    const seconds = Math.min(0.25, Math.max(0, now - last) / 1000);
    last = now;
    if (session.place === "race" && stage) {
      const { match, view: scene } = stage;
      session.tick(seconds);
      const alpha = session.running ? loop.advance(seconds) : 1;
      scene.update(session.running ? prev : carsNow(match), alpha, session.running ? seconds : 0);
      renderer.draw(scene);
      hud.frame(match, session.running ? seconds : 0, session.resume);
      if (session.running) audio.frame(match, seconds);
      book.watch(match);
      results.frame(match, book.outcome, seconds, !session.paused && !session.tall && !loading);
      hud.show(!results.open && !session.tall);
      if (session.running && settings.quality === "auto" && !slow && watch.tick(seconds)) {
        slow = true;
        hud.say("Графіку спрощено");
        refresh();
      }
      if (fps.tick(seconds) && settings.debug) hud.slow(match, fps, renderer.renderer.info.render.calls);
    } else {
      results.hide();
      garage.update(seconds);
      renderer.draw(garage);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Трассу собираем после первого кадра меню: игрок уже видит машину. Карты
  // остальных трасс догружаем следом, без сети они просто не покажутся.
  setTimeout(() => {
    mount(nextTrack())
      .catch(() => undefined)
      .then(() => Promise.allSettled(TRACKS.map((t) => shelf.get(t.id))))
      .then(refresh);
  }, 60);
}

/** Дать браузеру нарисовать шторку, прежде чем занять его сборкой трассы. */
const painted = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));

const shotOf = (tab: GarageTab) => (tab === "weapons" ? "front" : "car");
