import { FpsCounter } from "./app/fps";
import { BrowserInput } from "./app/platform/input";
import { hasWebGL2 } from "./app/platform/webgl";
import { loadSettings, saveSettings } from "./app/settings";
import { Hud } from "./app/ui/hud";
import { Results } from "./app/ui/results";
import { TERMINAL_07 } from "./game/content/terminal07";
import { Match } from "./game/match";
import { GameRenderer } from "./game/render/scene";
import { FixedStepLoop } from "./game/sim/loop";
import { cloneCar, loadPhysics } from "./game/sim/sim";
import { buildTrack } from "./game/sim/track";
import { createCommands } from "./game/sim/types";

const app = document.getElementById("app")!;

function fatal(text: string): void {
  const msg = document.createElement("div");
  msg.className = "fatal";
  msg.textContent = text;
  app.appendChild(msg);
}

async function boot(): Promise<void> {
  if (!hasWebGL2()) {
    fatal("Цей браузер не підтримує WebGL2. Відкрийте гру в Chrome або Safari.");
    return;
  }
  try {
    await loadPhysics();
  } catch (error) {
    console.error(error);
    fatal("Не вдалося запустити фізику (WebAssembly). Оновіть браузер або відкрийте гру в Chrome чи Safari.");
    return;
  }
  start();
}

function start(): void {
  const settings = loadSettings();
  const match = new Match(buildTrack(TERMINAL_07), Date.now() % 1e6);
  const renderer = new GameRenderer(app, match, settings.camera);
  const input = new BrowserInput(renderer.renderer.domElement, settings.steering);
  const commands = createCommands();
  const carsNow = () => match.sim.racers.map((r) => cloneCar(r.car));
  let prev = carsNow();

  const actions = {
    toggleCamera(): void {
      settings.camera = settings.camera === "track" ? "fixed" : "track";
      renderer.setCameraMode(settings.camera);
      applySettings();
    },
    toggleSteering(): void {
      settings.steering = settings.steering === "buttons" ? "drag" : "buttons";
      input.clear();
      input.mode = settings.steering;
      applySettings();
    },
    toggleDebug(): void {
      settings.debug = !settings.debug;
      applySettings();
    },
    reset: () => input.requestReset(),
    /** Новый заезд по той же трассе: страница, сцена и модели не перезагружаются. */
    restart(): void {
      match.restart();
      prev = carsNow();
      input.clear();
      loop.reset();
      hud.reset();
      renderer.debug.clear();
      renderer.snapCamera();
    },
  };
  const hud = new Hud(app, match, actions);
  const results = new Results(app, actions.restart);

  function applySettings(): void {
    renderer.debug.group.visible = settings.debug;
    hud.showSettings(settings);
    saveSettings(settings);
  }
  applySettings();

  const loop = new FixedStepLoop(() => {
    prev = carsNow();
    input.read(commands);
    match.step(commands);
    match.sim.racers.forEach((racer, i) => {
      // Машину переставили: не тянуть кадр через полтрассы.
      if (racer.events.some((e) => e.type === "return")) prev[i] = cloneCar(racer.car);
    });
    const { player } = match;
    if (player.events.some((e) => e.type === "return")) {
      renderer.debug.clear();
      renderer.snapCamera();
    }
    renderer.debug.record(player.car);
    hud.onEvents(player.events);
  });

  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (e.code === "KeyC") actions.toggleCamera();
    if (e.code === "KeyV") actions.toggleSteering();
    if (e.code === "KeyF") actions.toggleDebug();
    if (e.code === "KeyT") actions.restart();
    if (e.code === "Enter") results.press();
  });

  const fps = new FpsCounter();
  let last = performance.now();

  window.addEventListener("resize", () => renderer.resize());
  document.addEventListener("visibilitychange", () => {
    // После возврата из фона сбрасываем накопленное время и ввод.
    input.clear();
    loop.reset();
    last = performance.now();
  });

  hud.slow(match, fps, settings.debug);

  function frame(now: number): void {
    const frameSeconds = Math.min(0.25, Math.max(0, now - last) / 1000);
    last = now;
    const alpha = loop.advance(frameSeconds);
    renderer.render(prev, alpha, frameSeconds);
    hud.frame(match, frameSeconds);
    results.frame(match, frameSeconds);
    if (fps.tick(frameSeconds)) hud.slow(match, fps, settings.debug);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

void boot();
