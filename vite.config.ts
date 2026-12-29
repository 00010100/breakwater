import { defineConfig } from "vite";

export default defineConfig({
  // Относительные пути: собранную игру можно положить в любую папку хостинга.
  base: "./",
  server: {
    port: 5173,
  },
  build: {
    target: "es2022",
    // three.js ~0,5 МБ, физика Rapier с встроенным WASM ~3,4 МБ (сжато ~1,3 МБ).
    chunkSizeWarningLimit: 4200,
  },
});
