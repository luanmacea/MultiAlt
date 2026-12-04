/**
 * O último resultado da conferência da conta, gravado pelo backend na própria conta (`LastCheck`, dono, 03/12/2026):
 * "Account locked", ban e a situação ("Account status") continuam na lista depois de fechar e abrir o app. Antes só a
 * sessão inválida (`Valid`) sobrevivia; o resto vivia num mapa em memória e voltava como "Offline".
 *
 * Regras:
 * - o que foi lido NESTA sessão vence o gravado (é mais novo);
 * - o gravado some numa conferência nova (troca) ou num launch (o backend limpa em `mark_used`);
 * - é só o que a tela mostra: nada do launch lê isto (regra nº 1, nunca impede de jogar).
 */
import type { Account, AccountStanding, ModerationState, ModerationStatus } from "../types";
import { timeAgo } from "../types";

const STATES: readonly ModerationState[] = ["clean", "warned", "banned", "terminated", "locked"];

/** A moderação gravada, se tiver a forma que a tela espera (entrada estranha não derruba a lista). */
export function savedModeration(account: Account): ModerationStatus | null {
  const m = account.LastCheck?.Moderation as Partial<ModerationStatus> | null | undefined;
  if (!m || typeof m !== "object" || !STATES.includes(m.state as ModerationState)) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return { state: m.state as ModerationState, until: text(m.until), note: text(m.note), punishment: text(m.punishment) };
}

/** A situação da conta gravada, se tiver a forma esperada. */
export function savedStanding(account: Account): AccountStanding | null {
  const s = account.LastCheck?.Standing as Partial<AccountStanding> | null | undefined;
  if (!s || typeof s !== "object" || typeof s.status !== "string" || !s.status) return null;
  return { status: s.status, description: typeof s.description === "string" ? s.description : null };
}

/**
 * O mapa da tela: o gravado de cada conta, por baixo do que foi lido nesta sessão. Sem nada gravado devolve o mesmo
 * mapa (a mesma referência), para não redesenhar a lista à toa.
 */
export function withSaved<T>(accounts: readonly Account[], live: Map<number, T>, pick: (account: Account) => T | null): Map<number, T> {
  let merged: Map<number, T> | null = null;
  for (const account of accounts) {
    if (live.has(account.UserID) || !account.LastCheck) continue;
    const saved = pick(account);
    if (saved === null) continue;
    merged ??= new Map(live);
    merged.set(account.UserID, saved);
  }
  return merged ?? live;
}

/** Há quanto tempo foi a conferência gravada ("3h", "2d"), ou `null` sem uma. */
export function checkedAgo(account: Account): string | null {
  const at = account.LastCheck?.At;
  if (!at || Number.isNaN(Date.parse(at))) return null;
  return timeAgo(at);
}
