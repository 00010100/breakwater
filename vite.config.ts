import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 5173,
  },
  build: {
    target: "es2022",
    // three.js сам по себе ~0,5 МБ, это ожидаемо.
    chunkSizeWarningLimit: 800,
  },
});
