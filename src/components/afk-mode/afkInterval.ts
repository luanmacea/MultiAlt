/**
 * O intervalo do Modo AFK em texto curto. Fica fora de `recordings/triggers`
 * (gravações são PRO) porque as abas grátis (AFK clicks, Auto Rejoin) também
 * mostram o intervalo.
 */

/** "10 min", "2 min 30 s", "45 s". */
export function formatAfkIntervalSeconds(total: number): string {
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m === 0) return `${s} s`;
  return s ? `${m} min ${s} s` : `${m} min`;
}
