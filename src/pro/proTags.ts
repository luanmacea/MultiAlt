import { useSyncExternalStore } from "react";

/**
 * `General.ShowProTags` (Settings › App › "Show PRO tags") como valor que o
 * `ProBadge` lê sem depender do store. Quem lê ou grava a opção publica aqui
 * (store ao carregar as settings, `useSettings` ao carregar/gravar). Padrão: ligado.
 */
let show = true;
const listeners = new Set<() => void>();

export function publishShowProTags(raw: string | boolean | undefined | null) {
  const next = raw !== "false" && raw !== false;
  if (next === show) return;
  show = next;
  for (const listener of listeners) listener();
}

/** Lê o valor guardado de uma `settings` já carregada e publica. */
export function publishShowProTagsFrom(settings: Record<string, Record<string, string>> | null | undefined) {
  if (settings) publishShowProTags(settings.General?.ShowProTags);
}

export function useShowProTags(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => show,
  );
}
