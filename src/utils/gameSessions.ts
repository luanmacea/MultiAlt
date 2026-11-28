/**
 * Regras puras do histórico de sessões de jogo da página Session (14/11/2026):
 * o tempo que anda nas sessões em jogo, o texto de cada conta e o fim. Quem
 * agrupa os eventos em sessões é o backend (`build_game_sessions`). Ver
 * docs/features/history.md, "Histórico de sessões na página Session".
 */
import type { TOptions } from "i18next";
import type { GameSession, GameSessionAccount, SessionRecord } from "../types";
import { sessionEndLabel, type SessionEndLabel } from "./sessionHistory";

type Translate = (text: string, options?: TOptions) => string;

/** Duração da sessão agora: em jogo, conta do início até `now`. */
export function liveDurationMs(session: GameSession, now: number): number {
  if (session.ongoing) return Math.max(0, now - session.startedAt);
  return Math.max(0, session.durationMs);
}

/**
 * Tempo em jogo somado das contas, agora: o backend contou até `asOf`, e cada
 * conta ainda em jogo soma o que passou desde então.
 */
export function livePlayMs(session: GameSession, asOf: number, now: number): number {
  const extra = session.ongoing ? session.playingAccounts * Math.max(0, now - asOf) : 0;
  return Math.max(0, session.playMs + extra);
}

/** Tempo em jogo de uma conta agora (a mesma conta de `livePlayMs`). */
export function liveAccountPlayMs(account: GameSessionAccount, asOf: number, now: number): number {
  return Math.max(0, account.playMs + (account.end === "ongoing" ? Math.max(0, now - asOf) : 0));
}

/** "1 account" / "3 accounts" (o catálogo não usa o plural do i18next). */
export function accountCountLabel(count: number, t: Translate): string {
  return count === 1 ? t("1 account") : t("{{count}} accounts", { count });
}

/** Como uma conta terminou a sessão, nas mesmas palavras do painel da conta. */
export function accountEndLabel(account: GameSessionAccount, t: Translate): SessionEndLabel {
  const record: SessionRecord = {
    startedAt: account.joinedAt,
    endedAt: account.leftAt,
    placeId: null,
    jobId: null,
    end: account.end,
    dropKind: account.dropKind,
    reason: account.reason,
    code: account.code,
    message: account.message,
  };
  return sessionEndLabel(record, t);
}

/** Drops e rejoins de uma conta ("2 drops · 2 rejoins"); vazio sem nenhum. */
export function accountIncidentsLabel(account: Pick<GameSessionAccount, "drops" | "rejoins">, t: Translate): string {
  const parts: string[] = [];
  if (account.drops > 0) parts.push(account.drops === 1 ? t("1 drop") : t("{{count}} drops", { count: account.drops }));
  if (account.rejoins > 0)
    parts.push(account.rejoins === 1 ? t("1 rejoin") : t("{{count}} rejoins", { count: account.rejoins }));
  return parts.join(" · ");
}

/** Tira da lista as sessões que a tela já escondeu (X com o "Undo" pendente). */
export function visibleSessions(sessions: GameSession[], hidden: ReadonlySet<string>): GameSession[] {
  return hidden.size === 0 ? sessions : sessions.filter((s) => !hidden.has(s.id));
}
