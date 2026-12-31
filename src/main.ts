import { startApp } from "./app/app";
import { hasWebGL2 } from "./app/platform/webgl";
import { loadPhysics } from "./game/sim/sim";

const root = document.getElementById("app")!;
const splash = document.getElementById("splash");

/** Дать браузеру показать заставку, прежде чем занять его расчётами. */
const painted = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));

function fatal(text: string): void {
  splash?.remove();
  const message = document.createElement("div");
  message.className = "fatal";
  message.textContent = text;
  root.appendChild(message);
}

async function boot(): Promise<void> {
  if (!hasWebGL2()) {
    fatal("Цей браузер не підтримує WebGL2. Відкрий гру в Chrome або Safari.");
    return;
  }
  try {
    await Promise.all([loadPhysics(), painted()]);
  } catch (error) {
    console.error(error);
    fatal("Не вдалося запустити фізику (WebAssembly). Онови браузер або відкрий гру в Chrome чи Safari.");
    return;
  }
  startApp(root);
  splash?.remove();
}

void boot();
