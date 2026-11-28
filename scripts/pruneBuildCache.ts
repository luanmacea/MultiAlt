// Limpeza do cache de compilação do Rust (`src-tauri/target/<perfil>/incremental`).
//
// Cada combinação de features, edição e "com/sem testes" gera uma sessão
// incremental própria, e o rustc só apaga as antigas da MESMA combinação: as
// outras ficam para sempre. Em 08/11/2026 isso somava 17 GB (10 GB no debug,
// 6,5 GB no test-exe) dos 26 GB da `target/`. Apagar uma sessão nunca quebra
// nada: no máximo a próxima compilação daquela combinação demora um pouco mais.

import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

// As duas edições + o `cargo test --all-features` (e o `tauri dev`) usam
// combinações diferentes: com 4 por crate as que estão em uso sobrevivem.
export const INCREMENTAL_KEEP_PER_CRATE = 4;

/** O `test-exe` só compila as duas edições: uma sessão de cada basta. */
export function keepForProfile(profile: string): number {
  return profile === "test-exe" ? 2 : INCREMENTAL_KEEP_PER_CRATE;
}

export interface SessionEntry {
  name: string;
  mtimeMs: number;
}

/** Sessões a apagar: por crate, tudo que passa das `keep` mais novas. */
export function staleIncrementalSessions(
  sessions: SessionEntry[],
  keep: number = INCREMENTAL_KEEP_PER_CRATE,
): string[] {
  const byCrate = new Map<string, SessionEntry[]>();
  for (const s of sessions) {
    const cut = s.name.lastIndexOf("-");
    if (cut <= 0) continue;
    const crate = s.name.slice(0, cut);
    const list = byCrate.get(crate) ?? [];
    list.push(s);
    byCrate.set(crate, list);
  }
  const stale: string[] = [];
  for (const list of byCrate.values()) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs);
    stale.push(...list.slice(keep).map((s) => s.name));
  }
  return stale;
}

/**
 * Aplica a limpeza em todos os perfis de uma pasta `target`. Devolve os bytes
 * liberados. `keep` fixo (0 = apaga todas as sessões) vale para todos os perfis.
 */
export function pruneTargetDir(targetDir: string, keep?: number): number {
  let freed = 0;
  let profiles: string[];
  try {
    profiles = readdirSync(targetDir);
  } catch {
    return 0;
  }
  for (const profile of profiles) {
    const incremental = join(targetDir, profile, "incremental");
    let names: string[];
    try {
      names = readdirSync(incremental);
    } catch {
      continue;
    }
    const sessions = names.flatMap((name) => {
      try {
        const st = statSync(join(incremental, name));
        return st.isDirectory() ? [{ name, mtimeMs: st.mtimeMs }] : [];
      } catch {
        return [];
      }
    });
    for (const name of staleIncrementalSessions(sessions, keep ?? keepForProfile(profile))) {
      const dir = join(incremental, name);
      freed += dirSize(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return freed;
}

function dirSize(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    try {
      total += entry.isDirectory() ? dirSize(p) : statSync(p).size;
    } catch {
      // arquivo sumiu no meio: não conta
    }
  }
  return total;
}
