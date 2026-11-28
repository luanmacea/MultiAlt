/**
 * O teto da opção Random que vai para o backend: `0` (tempo fixo) com a opção
 * desligada, sem valor, ou com um teto que não passa do mínimo. O formato no
 * INI está em docs/features/random-timing.md.
 */
export function randomMaxFor(enabled: boolean, max: number, min: number): number {
  if (!enabled || !Number.isFinite(max) || max <= 0) return 0;
  return max > min ? max : 0;
}
