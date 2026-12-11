// Faixa do topo da Session › Simplificada (06/12/2026, pedido do dono): CPU e
// RAM do PC com o gráfico curto e as contagens de agora, no desenho do
// relatório de uso da barra do topo. Os números e o gráfico são os mesmos que
// a barra já lê (usageFeed.ts): esta faixa não chama nada. Um cartão só, as
// partes separadas por fios finos — número é tipografia, nunca caixa de KPI
// (DESIGN.md).
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { formatCpuPercent } from "../accounts/AccountUsage";
import { UsageChart } from "../layout/titlebar/usageCharts";
import { formatGb, historyMinutes } from "../layout/titlebar/usageHistory";
import { buildUsageReport } from "../layout/titlebar/usageReport";
import { useUsageFeed } from "../layout/titlebar/usageFeed";
import { formatMemoryReading } from "../../utils/memoryLimit";
import type { SessionCounts, SessionFilter } from "./SessionStats";

export function SessionUsageStrip({
  counts,
  attention,
  filter,
  onFilter,
}: {
  counts: SessionCounts;
  /** Contas no grupo "Needs attention" (caiu, não responde, reconectando, verificação). */
  attention: number;
  filter: SessionFilter | null;
  onFilter: (filter: SessionFilter | null) => void;
}) {
  const t = useTr();
  const store = useStore();
  const language = useTranslation().i18n.language;
  const { usage, history } = useUsageFeed();
  const report = buildUsageReport(usage, store.clientUsage, store.accounts);
  const ramTotal = report.pcRamTotalMb ?? Math.max(0, ...history.map((s) => s.pcRamMb ?? 0));
  const minutes = historyMinutes(history);

  // O nome lido é a frase da faixa de números ("1 playing"), como antes.
  const countButton = (key: SessionFilter, label: string, countLabel: string, tone: string) => {
    const pressed = filter === key;
    return (
      <button
        type="button"
        aria-pressed={pressed}
        disabled={counts[key] === 0 && !pressed}
        onClick={() => onFilter(pressed ? null : key)}
        title={pressed ? t("Show every account again") : t("Show only these accounts")}
        aria-label={t(countLabel, { count: counts[key] })}
        className="sx-count"
        data-tone={tone}
        data-testid={`session-strip-count-${key}`}
      >
        <span className="sx-count-num">{counts[key]}</span>
        <span className="sx-count-label">
          <i aria-hidden="true" />
          {label}
        </span>
      </button>
    );
  };

  return (
    <section className="session-box sx-strip sx-board" data-testid="session-usage-strip" aria-label={t("This PC")}>
      <div className="sx-strip-meter" aria-label={t("CPU")} role="group">
        <div className="ud-meter-top">
          <h2 className="ud-label">{t("CPU")}</h2>
          <span className="ud-window">{t("Last {{count}} min", { count: minutes })}</span>
        </div>
        <div className="sx-strip-reading">
          <span className="ud-big" data-testid="session-strip-cpu">
            {formatCpuPercent(report.pcCpu, language)}
          </span>
          <span className="sx-strip-sub">
            <i aria-hidden="true" data-tone="roblox" />
            {t("Roblox clients ({{count}})", { count: report.clients })} {formatCpuPercent(report.clientsCpu, language)}
          </span>
        </div>
        <UsageChart
          kind="cpu"
          testIdPrefix="session-strip-chart"
          pc={history.map((s) => s.pcCpu)}
          roblox={history.map((s) => s.robloxCpu)}
          max={100}
        />
      </div>

      <div className="sx-strip-meter" aria-label={t("RAM")} role="group">
        <div className="ud-meter-top">
          <h2 className="ud-label">{t("RAM")}</h2>
          <span className="ud-window">{t("Last {{count}} min", { count: minutes })}</span>
        </div>
        <div className="sx-strip-reading">
          <span className="ud-big" data-testid="session-strip-ram">
            {report.pcRamUsedMb === null ? "—" : formatGb(report.pcRamUsedMb, language)}
            {report.pcRamTotalMb ? (
              <span className="ud-big-of"> / {formatGb(report.pcRamTotalMb, language, 0)} GB</span>
            ) : null}
          </span>
          <span className="sx-strip-sub">
            <i aria-hidden="true" data-tone="roblox" />
            {t("Roblox clients ({{count}})", { count: report.clients })} {formatMemoryReading(report.clientsRamMb, language)}
          </span>
        </div>
        <UsageChart
          kind="ram"
          testIdPrefix="session-strip-chart"
          pc={history.map((s) => s.pcRamMb)}
          roblox={history.map((s) => s.robloxRamMb)}
          max={ramTotal}
        />
      </div>

      <div className="sx-strip-counts" role="group" aria-label={t("Right now")} data-tour="session-stats">
        <h2 className="ud-label">{t("Right now")}</h2>
        <div className="sx-count-row">
          {countButton("playing", t("Playing"), "{{count}} playing", "ok")}
          {countButton("dropped", t("Dropped"), "{{count}} dropped", "bad")}
          <span className="sx-count" data-tone={attention > 0 ? "warn" : "idle"} data-testid="session-strip-attention">
            <span className="sx-count-num">{attention}</span>
            <span className="sx-count-label">
              <AlertTriangle size={11} strokeWidth={1.9} aria-hidden="true" />
              {t("Needs attention")}
            </span>
          </span>
        </div>
      </div>
    </section>
  );
}
