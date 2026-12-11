import { useSyncExternalStore } from "react";
import type { AccountReport } from "../../utils/accountReport";

/**
 * O último relatório ("Check account") de cada conta, do lado da tela: o
 * cartão do painel (`AccountReportCard`) publica aqui o que leu, e o cabeçalho
 * do painel mostra os chips de e-mail e 2FA dele. O cabeçalho **só lê**: nunca
 * pede um relatório (seria uma segunda leitura no Roblox).
 */
const reports = new Map<number, AccountReport>();
const listeners = new Set<() => void>();

export function publishAccountReport(report: AccountReport): void {
  reports.set(report.userId, report);
  for (const listener of listeners) listener();
}

/** Para os testes: esquece tudo. */
export function clearAccountReports(): void {
  reports.clear();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAccountReport(userId: number): AccountReport | null {
  return useSyncExternalStore(subscribe, () => reports.get(userId) ?? null, () => null);
}
