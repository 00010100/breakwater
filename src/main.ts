import { FpsCounter } from "./app/fps";
import { BrowserInput } from "./app/platform/input";
import { hasWebGL2 } from "./app/platform/webgl";
import { loadSettings, saveSettings } from "./app/settings";
import { Hud } from "./app/ui/hud";
import { SHERSHEN } from "./game/content/cars";
import { TERMINAL_07 } from "./game/content/terminal07";
import { GameRenderer } from "./game/render/scene";
import { FixedStepLoop } from "./game/sim/loop";
import { cloneCar, loadPhysics, Simulation } from "./game/sim/sim";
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
  const sim = new Simulation(buildTrack(TERMINAL_07), SHERSHEN);
  const renderer = new GameRenderer(app, sim, settings.camera);
  const input = new BrowserInput(renderer.renderer.domElement, settings.steering);
  const commands = createCommands();
  let prevCar = cloneCar(sim.car);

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
  };
  const hud = new Hud(app, actions);

  function applySettings(): void {
    renderer.debug.group.visible = settings.debug;
    hud.showSettings(settings);
    saveSettings(settings);
  }
  applySettings();

  const loop = new FixedStepLoop(() => {
    prevCar = cloneCar(sim.car);
    input.read(commands);
    sim.step(commands);
    renderer.debug.record(sim.car);
    if (sim.events.some((e) => e.type === "return")) {
      // Машину переставили: не тянуть кадр и камеру через полтрассы.
      prevCar = cloneCar(sim.car);
      renderer.debug.clear();
      renderer.snapCamera();
    }
    hud.onEvents(sim.events);
  });

  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (e.code === "KeyC") actions.toggleCamera();
    if (e.code === "KeyV") actions.toggleSteering();
    if (e.code === "KeyF") actions.toggleDebug();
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

  hud.slow(sim, fps, settings.debug);

  function frame(now: number): void {
    const frameSeconds = Math.min(0.25, Math.max(0, now - last) / 1000);
    last = now;
    const alpha = loop.advance(frameSeconds);
    renderer.render(prevCar, alpha, frameSeconds);
    hud.frame(sim, frameSeconds);
    if (fps.tick(frameSeconds)) hud.slow(sim, fps, settings.debug);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

void boot();
