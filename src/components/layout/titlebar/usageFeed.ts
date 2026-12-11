// O uso do PC que a faixa da barra do topo já lê, guardado num lugar só
// (06/12/2026, Session › Simplificada): a faixa (`SessionStrip`) continua a
// única que chama `get_system_usage` e grava aqui cada leitura com a soma dos
// clientes; o relatório da barra e a faixa da página Session só leem. Nenhuma
// leitura nova. Em memória, enquanto o app está aberto — e sobrevive à faixa
// sumir com um modal aberto (antes o histórico morria junto com ela).
import { useSyncExternalStore } from "react";
import type { ProcessUsage, SystemUsage } from "../../../types";
import { pushSample, type UsageSample } from "./usageHistory";

export interface UsageFeed {
  /** A última leitura do PC (`null` antes da primeira, ou fora do Windows). */
  usage: SystemUsage | null;
  /** As amostras, da mais velha para a mais nova (usageHistory.ts). */
  history: readonly UsageSample[];
}

const EMPTY: UsageFeed = { usage: null, history: [] };
let feed: UsageFeed = EMPTY;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/**
 * Uma leitura nova da faixa vira uma amostra (a mesma leitura duas vezes não
 * conta). `clientUsage` é o que o polling de `get_running_instances` já trouxe.
 */
export function recordUsage(
  usage: SystemUsage | null,
  clientUsage: ReadonlyMap<number, ProcessUsage> | undefined,
  at = Date.now(),
): void {
  if (!usage || usage === feed.usage) return;
  let robloxCpu = 0;
  let robloxRamMb = 0;
  for (const u of clientUsage?.values() ?? []) {
    robloxCpu += u.cpuPercent ?? 0;
    robloxRamMb += u.ramMb;
  }
  const sample: UsageSample = {
    at,
    pcCpu: usage.cpuPercent ?? null,
    pcRamMb: usage.ramUsedMb ?? null,
    robloxCpu,
    robloxRamMb,
  };
  feed = { usage, history: pushSample(feed.history, sample) };
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => feed;

/** O uso do PC e o histórico curto, para quem só desenha. */
export function useUsageFeed(): UsageFeed {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Só para os testes: começa do zero. */
export function resetUsageFeed(): void {
  feed = EMPTY;
  emit();
}
