import { defineConfig } from "vite";

// Сервер берёт физику и правила прямо из src/game. Сборка нужна, чтобы Node
// понял TypeScript и пути без расширений; пакеты остаются в node_modules.
export default defineConfig({
  build: {
    ssr: true,
    outDir: "dist-server",
    target: "node20",
    minify: false,
    rollupOptions: { input: { main: "server/main.ts", worker: "server/worker.ts", telegram: "server/tools/telegram.ts", load: "server/tools/load.ts" } },
  },
});
