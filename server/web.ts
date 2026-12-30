import { resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

/** Отдавать собранную игру с того же адреса, что и /api с /ws. */
export function serveGame(app: FastifyInstance, dir: string): void {
  app.register(fastifyStatic, {
    root: resolve(dir),
    cacheControl: false,
    setHeaders: (reply, path) => {
      // В именах файлов из assets стоит отпечаток содержимого, а страница после выкладки меняется.
      void reply.header("cache-control", /[\\/]assets[\\/]/.test(path) ? "public, max-age=31536000, immutable" : "no-cache");
    },
  });
}
