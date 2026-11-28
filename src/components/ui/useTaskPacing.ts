import { useState, useEffect, useCallback } from "react";

/**
 * Ritmo da lista de tarefas das checagens (Diagnostics, Window checkup).
 *
 * Cada tarefa fica visível por um passo mínimo, para a lista ser lida em vez de
 * piscar. A última só termina quando a resposta do backend chegou (`resolved`).
 * Os testes de outras telas mudam estes números e os devolvem depois; sob
 * vitest o passo é 0, e a lista pula direto para o fim quando a resposta chega.
 */
export const taskPacing: { stepMs: number; reducedStepMs: number } = {
  stepMs: import.meta.env.MODE === "test" ? 0 : 520,
  reducedStepMs: 120,
};

function prefersReducedMotion(): boolean {
  const query = (globalThis as { matchMedia?: (q: string) => MediaQueryList }).matchMedia;
  if (typeof query !== "function") return false;
  return query("(prefers-reduced-motion: reduce)").matches;
}

function currentStepMs(): number {
  return prefersReducedMotion() ? taskPacing.reducedStepMs : taskPacing.stepMs;
}

export function useTaskPacing({
  total,
  active,
  resolved,
  halted,
}: {
  total: number;
  active: boolean;
  resolved: boolean;
  halted: boolean;
}): { index: number; reset: () => void } {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!active || halted || index >= total) return;
    const stepMs = currentStepMs();
    if (stepMs <= 0) {
      if (resolved) setIndex(total);
      return;
    }
    // A última tarefa espera a resposta antes de começar a contar o passo dela.
    if (!resolved && index >= total - 1) return;
    const timer = setTimeout(() => setIndex((at) => Math.min(at + 1, total)), stepMs);
    return () => clearTimeout(timer);
  }, [index, total, active, resolved, halted]);

  const reset = useCallback(() => setIndex(0), []);

  return { index, reset };
}
