import type { LaunchLogLevel } from "../../store";

/**
 * Filtro por nível da página Debug (lote de referência, item 11):
 * quatro baldes — erro, aviso, info (= info + success) e depuração. A linha
 * `debug` é detalhe para o suporte e começa escondida. A escolha fica no
 * módulo (como o `clearedSeq`), não no INI. Ver docs/features/console.md.
 */
export type LevelBucket = "error" | "warn" | "info" | "debug";

export const LEVEL_BUCKETS: readonly LevelBucket[] = ["error", "warn", "info", "debug"];

export const DEFAULT_BUCKETS: ReadonlySet<LevelBucket> = new Set<LevelBucket>(["error", "warn", "info"]);

export function bucketOf(level: LaunchLogLevel): LevelBucket {
  switch (level) {
    case "error":
      return "error";
    case "warn":
      return "warn";
    case "debug":
      return "debug";
    default:
      return "info";
  }
}

export function filterByBucket<T extends { level: LaunchLogLevel }>(lines: T[], on: ReadonlySet<LevelBucket>): T[] {
  if (LEVEL_BUCKETS.every((b) => on.has(b))) return lines;
  return lines.filter((line) => on.has(bucketOf(line.level)));
}

export function countByBucket(lines: { level: LaunchLogLevel }[]): Record<LevelBucket, number> {
  const counts: Record<LevelBucket, number> = { error: 0, warn: 0, info: 0, debug: 0 };
  for (const line of lines) counts[bucketOf(line.level)] += 1;
  return counts;
}

let chosen: ReadonlySet<LevelBucket> = DEFAULT_BUCKETS;

/** A escolha da pessoa sobrevive à página desmontar (fica no módulo). */
export function chosenBuckets(): ReadonlySet<LevelBucket> {
  return chosen;
}

export function setChosenBuckets(next: ReadonlySet<LevelBucket>): void {
  chosen = new Set(next);
}

/** Só para os testes. */
export function resetChosenBuckets(): void {
  chosen = DEFAULT_BUCKETS;
}
