import { defineConfig } from "vite";

/** Сервер игры (npm run server). Страница и запросы идут с одного адреса, даже с телефона в Wi-Fi. */
const proxy = {
  "/api": "http://127.0.0.1:8787",
  "/ws": { target: "ws://127.0.0.1:8787", ws: true },
};

export default defineConfig({
  // Относительные пути: собранную игру можно положить в любую папку хостинга.
  base: "./",
  server: {
    port: 5173,
    proxy,
  },
  preview: { proxy },
  build: {
    target: "es2022",
    // three.js ~0,5 МБ, физика Rapier с встроенным WASM ~3,4 МБ (сжато ~1,3 МБ).
    chunkSizeWarningLimit: 4200,
  },
});
