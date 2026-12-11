// As otimizações que valem agora num cliente, para o selo da Sessão
// (06/12/2026, frente A). Só lê o que o backend já mandou (memória, CPU) e o
// que está salvo (FastFlags do perfil normal, silenciar no fundo).
// Cliente aberto pelo site: o MultiAlt não o otimiza, a lista vem vazia.
import type { ClientCpu, ClientMemory } from "../types";

export type OptimizationId =
  | "memoryLimit"
  | "cpuControl"
  | "cpuEco"
  | "cpuCores"
  | "cpuBackgroundOnly"
  | "cpuPending"
  | "fpsCap"
  | "fastFlags"
  | "muteBackground";

export interface OptimizationTag {
  id: OptimizationId;
  value?: string;
}

export function activeOptimizations(input: {
  adopted: boolean;
  memory?: ClientMemory;
  cpu?: ClientCpu;
  fpsCap: number | null;
  fastFlagsOn: boolean;
  mutedInBackground: boolean;
}): OptimizationTag[] {
  if (input.adopted) return [];
  const tags: OptimizationTag[] = [];
  if (input.memory?.limitMb != null) tags.push({ id: "memoryLimit", value: String(input.memory.limitMb) });
  const cpu = input.cpu;
  if (cpu?.pending) {
    tags.push({ id: "cpuPending" });
  } else if (cpu?.applied) {
    tags.push({ id: "cpuControl" });
    if (cpu.eco) tags.push({ id: "cpuEco" });
    if (cpu.cores) tags.push({ id: "cpuCores", value: cpu.cores });
    if (cpu.lifted) tags.push({ id: "cpuBackgroundOnly" });
  }
  if (input.fpsCap != null) tags.push({ id: "fpsCap", value: String(input.fpsCap) });
  if (input.fastFlagsOn) tags.push({ id: "fastFlags" });
  if (input.mutedInBackground) tags.push({ id: "muteBackground" });
  return tags;
}

/**
 * O teto de FPS das FastFlags do perfil normal (`DFIntTaskSchedulerTargetFps`),
 * só com elas ligadas. Os perfis do Auto Rejoin não entram: o selo mostra o
 * padrão de quem abre pelo app.
 */
export function fpsCapFromFastFlags(optimization: Record<string, string> | undefined): number | null {
  if (!optimization || optimization.NormalEnableFastFlags !== "true") return null;
  try {
    const flags = JSON.parse(optimization.NormalFastFlagsJson ?? "") as Record<string, unknown>;
    const n = Number(flags?.DFIntTaskSchedulerTargetFps);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  } catch {
    return null;
  }
}
