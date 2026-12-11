import type { ModerationStatus } from "../types";
import type { AccountCheckOutcome } from "./accountCheck";
import { isActiveBan } from "./moderation";

/**
 * "Fix all" da janela de resultados do Check accounts (lote RAM+, onda 6).
 *
 * Regras (CLAUDE.md, "Senha guardada nunca se perde"):
 * - Sessão morta → `store.reloginAccounts` (o "Sign in again" de sempre): um
 *   navegador por vez, a pessoa resolve o captcha, o backend confere de quem é
 *   a sessão (`relogin_identity_check`) e a senha só muda por
 *   `Account::replace_password`. Este arquivo **não** grava nada.
 * - Trava "confirme que é humano" e ban que acabou → abre o navegador da conta
 *   (a mesma saída do relatório da conta, `accountReport.ts`), uma conta por
 *   vez, perguntando antes de cada uma: a pessoa está na frente da tela.
 * - Ban ativo e conta encerrada não têm conserto aqui (o caminho é a apelação).
 */
export type FixAction = "signIn" | "openBrowser";

export interface FixStep {
  userId: number;
  action: FixAction;
}

/** O que dá para consertar, com os novos logins primeiro. */
export function buildFixPlan(
  rows: { userId: number; outcome: AccountCheckOutcome }[],
  moderationByUserId: Map<number, ModerationStatus>,
  now: Date = new Date()
): FixStep[] {
  const signIn: FixStep[] = [];
  const browser: FixStep[] = [];
  for (const row of rows) {
    if (row.outcome === "invalid") {
      signIn.push({ userId: row.userId, action: "signIn" });
      continue;
    }
    const status = moderationByUserId.get(row.userId);
    if (!status) continue;
    const endedBan = status.state === "banned" && !isActiveBan(status, now);
    if (status.state === "locked" || endedBan) browser.push({ userId: row.userId, action: "openBrowser" });
  }
  return [...signIn, ...browser];
}

export interface FixDeps {
  /** O "Sign in again" do store (um navegador por vez, com conferência de identidade). */
  relogin: (userIds: number[]) => Promise<void>;
  openBrowser: (userId: number) => Promise<void>;
  /** Pergunta antes de abrir a próxima conta; `false` para tudo. */
  confirmNext: (userId: number) => Promise<boolean>;
}

/** Roda o plano: os logins num lote só (já é um por vez), depois um navegador por vez. */
export async function runFixPlan(plan: FixStep[], deps: FixDeps): Promise<void> {
  const signIn = plan.filter((s) => s.action === "signIn").map((s) => s.userId);
  if (signIn.length > 0) await deps.relogin(signIn);
  for (const step of plan) {
    if (step.action !== "openBrowser") continue;
    if (!(await deps.confirmNext(step.userId))) return;
    await deps.openBrowser(step.userId);
  }
}
