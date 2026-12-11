import { useTranslation } from "react-i18next";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import type { ProcessUsage } from "../../types";
import { formatMemoryReading } from "../../utils/memoryLimit";
import { formatDuration } from "../../utils/sessionHistory";

/**
 * CPU, memória e tempo aberto do cliente de uma conta (lote RAM+, onda 1):
 * colunas opcionais da lista, linha no card e no painel. Só leitura: os números
 * chegam no `usage` do `get_running_instances` (commands/process_usage.rs),
 * que o store já pede a cada 2,5 s. Conta sem cliente aberto mostra "—".
 */

/** "12.5%" ("12,5%" em pt/es/de); `null` (primeira leitura) = "—". */
export function formatCpuPercent(value: number | null | undefined, language?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const text = (Math.round(value * 10) / 10).toFixed(1);
  return `${/^(pt|es|de)(-|_|$)/i.test(language ?? "") ? text.replace(".", ",") : text}%`;
}

export type UsageKind = "cpu" | "ram" | "uptime";

export function usageText(usage: ProcessUsage | undefined, kind: UsageKind, language?: string): string {
  if (!usage) return "—";
  if (kind === "cpu") return formatCpuPercent(usage.cpuPercent, language);
  if (kind === "ram") return formatMemoryReading(usage.ramMb, language);
  return formatDuration(usage.uptimeSecs * 1000);
}

/** Uma célula da lista (`cpu`, `ram` ou `uptime`). */
export function UsageCell({ userId, kind }: { userId: number; kind: UsageKind }) {
  const store = useStore();
  const language = useTranslation().i18n.language;
  const usage = store.clientUsage?.get(userId);
  return (
    <span data-testid={`account-usage-${kind}-${userId}`} className={usage ? undefined : "text-[var(--ink-dim)]"}>
      {usageText(usage, kind, language)}
    </span>
  );
}

/**
 * A linha de uso ("CPU 12.5% · 1,187 MB · open 1h 05m") do card e do painel.
 * Sem cliente aberto, nada. `kinds` escolhe as partes (o card segue as colunas
 * ligadas; o painel mostra as três).
 */
export function UsageLine({
  userId,
  kinds = ["cpu", "ram", "uptime"],
  className = "",
}: {
  userId: number;
  kinds?: readonly UsageKind[];
  className?: string;
}) {
  const t = useTr();
  const store = useStore();
  const language = useTranslation().i18n.language;
  const usage = store.clientUsage?.get(userId);
  if (!usage || kinds.length === 0) return null;
  const parts = kinds.map((kind) =>
    kind === "cpu"
      ? t("CPU {{value}}", { value: formatCpuPercent(usage.cpuPercent, language) })
      : kind === "ram"
        ? formatMemoryReading(usage.ramMb, language)
        : t("open {{time}}", { time: formatDuration(usage.uptimeSecs * 1000) })
  );
  return (
    <div
      data-testid={`account-usage-line-${userId}`}
      className={`text-[11.5px] leading-4 tabular-nums text-[var(--ink-muted)] truncate ${className}`}
    >
      {parts.join(" · ")}
    </div>
  );
}
