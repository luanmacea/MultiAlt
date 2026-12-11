import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { useTr } from "../../i18n/text";
import { CPU_PRIORITY_SETTING, formatCores, parseCpuPriority, type CoreChoice, type CpuPriority } from "../../utils/cpuControl";

/*
 * Peças do controle de CPU usadas pelo chip de cada conta (session/CpuControl.tsx)
 * e pelos campos de padrão de todas (cpu/CpuControlFields.tsx, na Session e em
 * Settings › Performance). Saíram do CpuControl.tsx em 06/12/2026 sem mudar nada.
 */

/** O que o backend diz dos núcleos deste PC (`get_cpu_control_info`). */
export interface CpuInfo {
  logicalThreads?: number;
  hybrid?: boolean;
  performanceThreads?: number;
  efficiencyThreads?: number;
}

/** Os núcleos e as threads deste PC (uma pergunta curta ao montar). */
export function useCpuInfo(): CpuInfo | null {
  const [info, setInfo] = useState<CpuInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    void invoke<CpuInfo>("get_cpu_control_info")
      .catch(() => null)
      .then((value) => {
        if (!cancelled) setInfo(value ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return info;
}

export type Translate = ReturnType<typeof useTr>;

export function priorityText(priority: CpuPriority, t: Translate): string {
  return priority === "high" ? t("High priority") : priority === "low" ? t("Low priority") : t("Normal priority");
}

export function capText(cores: number, t: Translate, lang: string): string {
  if (cores === 1) return t("1 core");
  // "½ core", "¼ core": fração de um núcleo fica no singular.
  if (cores < 1) return t("{{cores}} core", { cores: formatCores(cores, lang) });
  return t("{{cores}} cores", { cores: formatCores(cores, lang) });
}

export function coreText(choice: CoreChoice, t: Translate): string {
  return choice === "efficiency"
    ? t("Efficiency cores only")
    : choice === "performance"
      ? t("Performance cores only")
      : t("All cores");
}

export function defaultPriorityOf(settings: Record<string, Record<string, string>> | null | undefined): CpuPriority {
  return parseCpuPriority(settings?.[CPU_PRIORITY_SETTING.section]?.[CPU_PRIORITY_SETTING.key]) ?? "normal";
}

export function hardLimitWarning(t: Translate): string {
  return t(
    "A hard limit really slows the client down: an account that moves may lag and teleport for other players. Use it only for alts standing still (AFK)."
  );
}
