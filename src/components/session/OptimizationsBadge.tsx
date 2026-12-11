// Selo das otimizações ativas de um cliente (Sessão, 06/12/2026, frente A):
// um ícone; o tooltip lista o que vale agora. Só leitura.
import { Gauge } from "lucide-react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import { Tooltip } from "../ui/Tooltip";
import { activeOptimizations, fpsCapFromFastFlags, type OptimizationTag } from "../../utils/activeOptimizations";

type Translate = ReturnType<typeof useTr>;

function tagText(tag: OptimizationTag, t: Translate): string {
  switch (tag.id) {
    case "memoryLimit":
      return t("Memory limit: {{value}} MB", { value: tag.value ?? "" });
    case "cpuControl":
      return t("CPU control");
    case "cpuEco":
      return t("Efficiency mode");
    case "cpuCores":
      return tag.value === "performance" ? t("Performance cores only") : t("Efficiency cores only");
    case "cpuBackgroundOnly":
      return t("CPU limits only in the background");
    case "cpuPending":
      return t("CPU control starts in a moment");
    case "fpsCap":
      return t("FPS cap: {{value}}", { value: tag.value ?? "" });
    case "fastFlags":
      return t("Fast flags");
    case "muteBackground":
      return t("Muted in the background");
  }
}

/**
 * `icon` (padrão): só o ícone, para as linhas apertadas. `text`: "N optimizations
 * applied" com o ícone, a linha 3 do rodapé do cartão da Sessão.
 */
export function OptimizationsBadge({ userId, variant = "icon" }: { userId: number; variant?: "icon" | "text" }) {
  const t = useTr();
  const store = useStore();
  const adopted = store.adoptedClients?.has(userId) ?? false;
  const optimization = store.settings?.Optimization;
  const tags = activeOptimizations({
    adopted,
    memory: store.clientMemory?.get(userId),
    cpu: store.clientCpu?.get(userId),
    fpsCap: fpsCapFromFastFlags(optimization),
    fastFlagsOn: optimization?.NormalEnableFastFlags === "true",
    mutedInBackground:
      IS_PRO_BUILD &&
      store.platformCapabilities?.supportsLiveAudio === true &&
      optimization?.MuteBackgroundClients === "true",
  });
  const lines = adopted
    ? [t("Opened from the website: MultiAlt doesn't optimize this client.")]
    : tags.length === 0
      ? [t("No optimizations active")]
      : tags.map((tag) => tagText(tag, t));
  const active = tags.length > 0;
  const summary = adopted
    ? t("Not optimized by MultiAlt")
    : tags.length === 0
      ? t("No optimizations applied")
      : tags.length === 1
        ? t("1 optimization applied")
        : t("{{count}} optimizations applied", { count: tags.length });
  if (variant === "text") {
    return (
      <Tooltip
        content={
          <ul className="flex flex-col gap-0.5">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        }
      >
        <span
          tabIndex={0}
          aria-label={`${summary}: ${lines.join(", ")}`}
          data-testid={`session-optimizations-${userId}`}
          data-active={active ? "true" : "false"}
          className={`sp-opt sp-opt-text inline-flex max-w-full items-center gap-1 rounded-md ${
            active ? "text-[var(--accent-color)]" : "text-[var(--ink-dim)]"
          }`}
        >
          <Gauge size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{summary}</span>
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip
      content={
        <ul className="flex flex-col gap-0.5">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      }
    >
      <span
        role="img"
        tabIndex={0}
        aria-label={lines.join(", ")}
        data-testid={`session-optimizations-${userId}`}
        data-active={active ? "true" : "false"}
        className={`sp-opt inline-flex h-5 w-5 items-center justify-center rounded-md ${
          active ? "text-[var(--accent-color)]" : "text-[var(--ink-dim)]"
        }`}
      >
        <Gauge size={13} strokeWidth={1.75} aria-hidden="true" />
      </span>
    </Tooltip>
  );
}
