import { compareSemver, coreOf, isPrerelease } from "./semver";

/**
 * Que texto a janela e a faixa de atualização usam (docs/pro/beta-testers.md):
 * - `normal`: atualização de sempre;
 * - `test`: a versão oferecida é de teste (`x.y.z-beta.N`, só beta tester);
 * - `stable-of-test`: a instalada é de teste e chegou a stable do mesmo número
 *   (ou de um maior).
 * Versão ilegível cai no texto normal.
 */
export type UpdateTrack = "normal" | "test" | "stable-of-test";

export function updateTrack(currentVersion: string, offeredVersion: string): UpdateTrack {
  if (isPrerelease(offeredVersion)) return "test";
  const current = coreOf(currentVersion);
  const offered = coreOf(offeredVersion);
  if (current && offered && isPrerelease(currentVersion) && (compareSemver(offered, current) ?? -1) >= 0) {
    return "stable-of-test";
  }
  return "normal";
}
