/**
 * "What's new" com novidade não lida (dono, 07/12/2026): o ícone da barra de
 * título ganha um ponto quando a versão que está rodando ainda não foi vista na
 * página What's new. Guarda só o número da versão no `localStorage` (preferência
 * de quem está na máquina; ver docs/architecture.md, "Exceções à regra").
 *
 * Sem nada guardado (instalação nova ou quem veio de uma versão sem este
 * registro) conta como não lida: um ponto que leva às notas da versão atual.
 */
export const WHATS_NEW_SEEN_KEY = "ram_whats_new_seen";

export function readWhatsNewSeen(): string | null {
  try {
    return localStorage.getItem(WHATS_NEW_SEEN_KEY);
  } catch {
    return null;
  }
}

export function writeWhatsNewSeen(version: string): void {
  try {
    localStorage.setItem(WHATS_NEW_SEEN_KEY, version);
  } catch {
    // Sem localStorage o ponto só volta a aparecer; nada se perde.
  }
}

/** Há novidade quando a versão atual é conhecida e não é a última vista. */
export function hasUnreadWhatsNew(current: string | null, seen: string | null): boolean {
  return Boolean(current) && seen !== current;
}
