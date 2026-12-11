// Conta do relatório que abre ao pôr o mouse no uso do PC (barra do topo,
// 06/12/2026). Só junta o que o app já mede (`get_system_usage` e o `usage` de
// cada cliente do `get_running_instances`): nenhuma leitura nova. Puro.
import type { Account, ProcessUsage, SystemUsage } from "../../../types";

type AccountLike = Pick<Account, "UserID" | "Alias" | "Username">;

export interface UsageReportRow<A extends AccountLike = AccountLike> {
  userId: number;
  account: A | null;
  cpuPercent: number | null;
  ramMb: number;
}

export interface UsageReport<A extends AccountLike = AccountLike> {
  clients: number;
  pcCpu: number | null;
  pcRamUsedMb: number | null;
  pcRamTotalMb: number | null;
  /** Soma dos clientes abertos (CPU só dos que já têm leitura). */
  clientsCpu: number;
  clientsRamMb: number;
  /** O resto do PC: o total menos os clientes (o próprio MultiAlt entra aqui, o app não mede o seu). */
  restCpu: number | null;
  restRamMb: number | null;
  rows: UsageReportRow<A>[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Mais pesado primeiro: CPU (sem leitura vai para o fim), depois RAM, depois o id (ordem estável). */
export function compareHeaviest(a: UsageReportRow, b: UsageReportRow): number {
  const ac = a.cpuPercent ?? -1;
  const bc = b.cpuPercent ?? -1;
  if (ac !== bc) return bc - ac;
  if (a.ramMb !== b.ramMb) return b.ramMb - a.ramMb;
  return a.userId - b.userId;
}

export function buildUsageReport<A extends AccountLike>(
  system: SystemUsage | null,
  clientUsage: Map<number, ProcessUsage> | undefined,
  accounts: readonly A[],
): UsageReport<A> {
  const byId = new Map(accounts.map((a) => [a.UserID, a]));
  const rows: UsageReportRow<A>[] = [];
  for (const [userId, usage] of clientUsage ?? []) {
    rows.push({ userId, account: byId.get(userId) ?? null, cpuPercent: usage.cpuPercent, ramMb: usage.ramMb });
  }
  rows.sort(compareHeaviest);
  const clientsCpu = round1(rows.reduce((sum, r) => sum + (r.cpuPercent ?? 0), 0));
  const clientsRamMb = rows.reduce((sum, r) => sum + r.ramMb, 0);
  const pcCpu = system?.cpuPercent ?? null;
  const pcRamUsedMb = system?.ramUsedMb ?? null;
  return {
    clients: rows.length,
    pcCpu,
    pcRamUsedMb,
    pcRamTotalMb: system?.ramTotalMb ?? null,
    clientsCpu,
    clientsRamMb,
    restCpu: pcCpu === null ? null : round1(Math.max(0, pcCpu - clientsCpu)),
    restRamMb: pcRamUsedMb === null ? null : Math.max(0, pcRamUsedMb - clientsRamMb),
    rows,
  };
}
