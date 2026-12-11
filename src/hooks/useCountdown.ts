import { useEffect, useState } from "react";

/**
 * Contagem até uma hora que o backend mandou (Unix ms): a pausa entre contas
 * do criador e do lote de avatares (investigação das contas trancadas,
 * 06/12/2026). `null` não conta nada.
 */
export function useCountdown(untilMs: number | null | undefined): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!untilMs) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [untilMs]);
  return untilMs ? formatCountdown(untilMs - now) : null;
}

/** Milissegundos → "m:ss" (nunca negativo). */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
