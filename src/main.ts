import { FpsCounter } from "./app/fps";
import { BrowserInput } from "./app/platform/input";
import { hasWebGL2 } from "./app/platform/webgl";
import { ARENA_HALF_SIZE, GameRenderer } from "./game/render/scene";
import { FixedStepLoop } from "./game/sim/loop";
import { cloneCar, createSimState, localVelocity, resetCar, step } from "./game/sim/sim";
import { createCommands } from "./game/sim/types";

const app = document.getElementById("app")!;

if (!hasWebGL2()) {
  const msg = document.createElement("div");
  msg.className = "fatal";
  msg.textContent =
    "Цей браузер не підтримує WebGL2. Відкрийте гру в Chrome або Safari.";
  app.appendChild(msg);
} else {
  start();
}

function start(): void {
  const renderer = new GameRenderer(app);
  const input = new BrowserInput(renderer.renderer.domElement);
  const commands = createCommands();
  const state = createSimState();
  let prevCar = cloneCar(state.car);

  const loop = new FixedStepLoop(() => {
    prevCar = cloneCar(state.car);
    input.read(commands);
    if (input.consumeReset() || outOfArena()) {
      resetCar(state);
      prevCar = cloneCar(state.car);
      renderer.snapCamera(state.car);
    }
    step(state, commands);
  });

  function outOfArena(): boolean {
    const { x, y } = state.car;
    return Math.abs(x) > ARENA_HALF_SIZE || Math.abs(y) > ARENA_HALF_SIZE;
  }

  const hud = document.createElement("div");
  hud.className = "hud";
  app.appendChild(hud);

  const hint = document.createElement("div");
  hint.className = "hint";
  const touch = matchMedia("(pointer: coarse)").matches;
  hint.textContent = touch
    ? "Ліва чверть — вліво, друга чверть — вправо, права половина — гальмо"
    : "A/D або ←/→ — кермо, S або ↓ — гальмо, R — повернути авто";
  app.appendChild(hint);

  const fps = new FpsCounter();
  let last = performance.now();

  window.addEventListener("resize", () => renderer.resize());
  document.addEventListener("visibilitychange", () => {
    // После возврата из фона сбрасываем накопленное время и ввод.
    input.clear();
    loop.reset();
    last = performance.now();
  });

  renderer.snapCamera(state.car);

  function frame(now: number): void {
    const frameSeconds = Math.min(0.25, (now - last) / 1000);
    last = now;
    const alpha = loop.advance(frameSeconds);
    renderer.render(prevCar, state.car, alpha, frameSeconds);

    if (fps.tick(frameSeconds)) {
      const { forward, lateral } = localVelocity(state.car);
      const slip = (Math.atan2(lateral, Math.max(0.1, Math.abs(forward))) * 180) / Math.PI;
      hud.textContent =
        `FPS ${fps.fps.toFixed(0)}  худший кадр ${fps.worstMs.toFixed(1)} мс\n` +
        `скорость ${(forward * 3.6).toFixed(0)} км/ч  занос ${slip.toFixed(1)}°`;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
