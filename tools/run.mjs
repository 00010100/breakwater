// Запускает файл TypeScript из tools/ тем же Vite, что собирает игру: node tools/run.mjs tools/measure.ts
import path from "node:path";
import { runnerImport } from "vite";

const [file] = process.argv.splice(2, 1);
await runnerImport(path.resolve(file), { configFile: false, logLevel: "error" });
