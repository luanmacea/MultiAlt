/**
 * Apaga o cache de compilação velho da `src-tauri/target` (ver pruneBuildCache.ts).
 *
 *   bun run prune:cache                 # só as sessões incrementais velhas (roda sozinho
 *                                       # no fim do `bun run check` e do `bun run build:test`)
 *   bun scripts/prune-build-cache.ts --session-end
 *                                       # fim de uma sessão do Claude Code (hook SessionEnd
 *                                       # em .claude/settings.local.json): apaga TODO o cache
 *                                       # incremental; as dependências compiladas ficam, para a
 *                                       # próxima sessão não recompilar tudo do zero
 *
 * Com cargo/rustc rodando (outra sessão compilando) não apaga nada: tirar o cache
 * debaixo de um build em andamento o quebra.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pruneTargetDir } from "./pruneBuildCache";

const target = process.env.CARGO_TARGET_DIR ?? join(import.meta.dir, "..", "src-tauri", "target");
const sessionEnd = process.argv.includes("--session-end");

function cargoIsRunning(): boolean {
  if (process.platform !== "win32") return false;
  const list = spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
  return /"(cargo|rustc)\.exe"/i.test(list.stdout ?? "");
}

if (cargoIsRunning()) {
  if (!sessionEnd) console.log("cache de compilação: cargo rodando, limpeza pulada");
  process.exit(0);
}

const freed = pruneTargetDir(target, sessionEnd ? 0 : undefined);
if (freed > 0) {
  console.log(`cache de compilação: ${(freed / 1073741824).toFixed(2)} GB liberados`);
}
