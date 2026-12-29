import { GameAudio } from "../game/audio/sound";
import { type PaintId, paintOf } from "../game/content/paints";
import { TERMINAL_07 } from "../game/content/terminal07";
import type { TrapId } from "../game/content/weapons";
import { LAPS, Match } from "../game/match";
import { nextCamera } from "../game/render/camera";
import type { RaceView } from "../game/render/raceView";
import { GameRenderer } from "../game/render/scene";
import { FixedStepLoop } from "../game/sim/loop";
import { cloneCar } from "../game/sim/sim";
import { buildTrack } from "../game/sim/track";
import { createCommands } from "../game/sim/types";
import { FpsCounter } from "./fps";
import { BrowserInput } from "./platform/input";
import { FrameWatch } from "./quality";
import { type Place, Session } from "./session";
import { loadSettings, type Quality, saveSettings } from "./settings";
import { Hud } from "./ui/hud";
import { Menu } from "./ui/menu";
import { Results } from "./ui/results";
import { CAMERA_NAME, Sheet } from "./ui/sheet";

const QUALITIES: readonly Quality[] = ["auto", "simple", "full"];
/** Столько первых заездов идут с подсказкой по кнопкам. */
const TEACH_RACES = 2;

/** Запуск игры: меню, гараж и заезды на одном canvas. Вызывать после загрузки физики. */
export function startApp(root: HTMLElement): void {
  const settings = loadSettings();
  const session = new Session();
  const track = buildTrack(TERMINAL_07);
  const match = new Match(track, Date.now() % 1e6, settings.trap);
  match.choosePaint(settings.paint);
  const renderer = new GameRenderer(root);
  const { garage } = renderer;
  const audio = new GameAudio(!settings.sound);
  const commands = createCommands();
  const watch = new FrameWatch();
  const carsNow = () => match.sim.racers.map((r) => cloneCar(r.car));
  let prev = carsNow();
  let view: RaceView | null = null;
  /** Настройки открыты из меню. */
  let settingsOpen = false;
  /** Автоматика уже упростила графику. */
  let slow = false;

  /** Сцена заезда собирается, пока игрок смотрит на меню, или при первом старте. */
  const race = (): RaceView => {
    if (!view) {
      view = renderer.buildRace(match, settings.camera);
      view.debug.group.visible = settings.debug;
    }
    return view;
  };
  const live = () => match.sim.countdown === 0 && match.player.race.finish === null;

  const go = (place: Place): void => {
    session.go(place);
    settingsOpen = false;
    root.dataset.place = place;
    menu.show(place);
    hud.show(place === "race");
    if (place !== "race") {
      audio.idle();
      garage.show(place === "home" ? "home" : "car");
    }
    refresh();
  };

  const startRace = (): void => {
    const scene = race();
    match.choosePaint(settings.paint);
    match.chooseTrap(settings.trap);
    match.restart();
    scene.repaint();
    scene.reset();
    prev = carsNow();
    input.clear();
    loop.reset();
    watch.reset();
    hud.reset(settings.races < TEACH_RACES, settings.trap);
    settings.races += 1;
    go("race");
  };

  const actions = {
    race: startRace,
    rematch: startRace,
    restart: startRace,
    home: () => go("home"),
    garage: () => {
      const from = session.place;
      go("garage");
      if (from === "race") garage.snap();
    },
    tab: () => garage.show("car"),
    chooseTrap(trap: TrapId): void {
      if (trap !== settings.trap) audio.play("clank", 0.6);
      settings.trap = trap;
      garage.show("rear");
      refresh();
    },
    choosePaint(paint: PaintId): void {
      if (paint !== settings.paint) audio.play("drop", 0.5);
      settings.paint = paint;
      garage.show("car");
      refresh();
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
      if (match.player.race.finish !== null) return;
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
      view?.setCameraMode(settings.camera);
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
      if (view) view.debug.group.visible = settings.debug;
      refresh();
    },
  };

  const hud = new Hud(root, match, actions.pause);
  const results = new Results(root, actions);
  const menu = new Menu(root, track, LAPS, match.teams.length, actions);
  const sheet = new Sheet(root, actions);
  const input = new BrowserInput(renderer.renderer.domElement, settings.steering, hud.weaponPads, hud.steerPads);

  /** Привести экран в соответствие с настройками и местом, где сейчас игрок. */
  function refresh(): void {
    menu.sync(settings);
    hud.sync(settings);
    sheet.sync(settings);
    sheet.show(session, settingsOpen);
    garage.setCar(paintOf(settings.paint).color, settings.trap);
    renderer.setSimple(settings.quality === "simple" || (settings.quality === "auto" && slow));
    const { right, bottom } = menu.insets(session.place);
    renderer.setInsets(right, bottom);
    saveSettings(settings);
  }

  const loop = new FixedStepLoop(() => {
    prev = carsNow();
    input.read(commands);
    match.step(commands);
    match.sim.racers.forEach((racer, i) => {
      // Машину переставили: не тянуть кадр через полтрассы.
      if (racer.events.some((e) => e.type === "return")) prev[i] = cloneCar(racer.car);
    });
    const { player } = match;
    const scene = race();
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
    if (e.code === "KeyX" && place === "garage") actions.chooseTrap(settings.trap === "oil" ? "mine" : "oil");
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
    if (session.place === "race") {
      session.tick(seconds);
      const scene = race();
      const alpha = session.running ? loop.advance(seconds) : 1;
      scene.update(session.running ? prev : carsNow(), alpha, session.running ? seconds : 0);
      renderer.draw(scene);
      hud.frame(match, session.running ? seconds : 0, session.resume);
      if (session.running) audio.frame(match, seconds);
      results.frame(match, seconds, !session.paused && !session.tall);
      hud.show(!results.open && !session.tall);
      if (session.running && settings.quality === "auto" && !slow && watch.tick(seconds)) {
        slow = true;
        hud.say("Графіку спрощено");
        refresh();
      }
      if (fps.tick(seconds) && settings.debug) hud.slow(match, fps, renderer.renderer.info.render.calls);
    } else {
      results.frame(match, seconds, false);
      garage.update(seconds);
      renderer.draw(garage);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Порт собираем после первого кадра меню: игрок уже видит машину.
  setTimeout(race, 60);
}
