/**
 * O `bun run tauri …` do projeto: chama a CLI do Tauri como antes e, no
 * `tauri build`, acrescenta o `--remap-path-prefix` (ver remapPaths.ts) para o
 * exe não levar o caminho de quem compilou. Todo build do projeto passa por
 * aqui (os scripts de build e o workflow de release, `bun tauri`).
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tauriEnvFor } from "./remapPaths";

const ROOT = join(import.meta.dir, "..");
const args = process.argv.slice(2);
const cli = createRequire(join(ROOT, "package.json")).resolve("@tauri-apps/cli/tauri.js");

const run = spawnSync(process.execPath, [cli, ...args], {
  cwd: process.cwd(),
  stdio: "inherit",
  env: { ...process.env, ...tauriEnvFor(args, process.env, ROOT) },
});
if (run.error) {
  console.error(run.error.message);
  process.exit(1);
}
process.exit(run.status ?? 1);
