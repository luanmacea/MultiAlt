// O relatório que abre sobre o uso do PC na barra do topo (06/12/2026;
// redesenhado no mesmo dia num painel largo a pedido do dono: gráfico dos
// últimos minutos, a RAM dividida e barras por conta). Lê só o que o app já
// mede (usageReport.ts) e o histórico que a faixa guarda (usageHistory.ts).
// Um cartão só: números grandes são tipografia, as partes se separam por
// linhas finas, nada de caixa por métrica (DESIGN.md).
import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, User } from "lucide-react";
import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import { useAccountLabel } from "../../../hooks/useAccountLabel";
import { formatMemoryReading } from "../../../utils/memoryLimit";
import { formatCpuPercent } from "../../accounts/AccountUsage";
import { AccountAvatar } from "../../accounts/AccountAvatar";
import { buildUsageReport } from "./usageReport";
import { UsageBar, UsageChart } from "./usageCharts";
import {
  barFraction,
  clampPanel,
  formatGb,
  historyMinutes,
  ramSplit,
  type UsageSample,
} from "./usageHistory";
import type { SystemUsage } from "../../../types";

export function UsageReportPanel({
  id,
  usage,
  history,
  anchorRef,
}: {
  id: string;
  usage: SystemUsage | null;
  history: readonly UsageSample[];
  anchorRef: RefObject<HTMLElement | null>;
}) {
  const t = useTr();
  const store = useStore();
  const { i18n } = useTranslation();
  const language = i18n.language;
  const label = useAccountLabel();
  const report = buildUsageReport(usage, store.clientUsage, store.accounts);

  // Centrado no resumo e sempre inteiro na janela (também numa janela estreita).
  const [box, setBox] = useState<{ left: number; width: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current;
      const rect = anchor?.getBoundingClientRect();
      const { left, width } = clampPanel(rect?.left ?? 0, rect?.width ?? 0, window.innerWidth);
      setBox({ left, width, top: Math.round((rect?.bottom ?? 0) + 6) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchorRef]);

  const cpuMax = Math.max(0, ...report.rows.map((r) => r.cpuPercent ?? 0));
  const ramMax = Math.max(0, ...report.rows.map((r) => r.ramMb));
  const split = ramSplit(report.clientsRamMb, report.pcRamUsedMb, report.pcRamTotalMb);
  const ramTotal = report.pcRamTotalMb ?? Math.max(0, ...history.map((s) => s.pcRamMb ?? 0));
  const ramSub = (mb: number | null) => (mb === null ? "—" : formatMemoryReading(mb, language));
  const minutes = historyMinutes(history);
  const robloxLabel = t("Roblox clients ({{count}})", { count: report.clients });

  const style: CSSProperties | undefined = box
    ? { left: box.left, width: box.width, top: box.top, maxHeight: `calc(100vh - ${box.top + 12}px)` }
    : undefined;

  return (
    <div
      id={id}
      role="region"
      aria-label={t("PC usage report")}
      data-testid="usage-report"
      dir={i18n.dir?.(language) ?? undefined}
      className="ud"
      style={style}
    >
      <header className="ud-head">
        <h2 className="ud-title">
          <span aria-hidden="true" className="ud-live" data-live={report.clients > 0 ? "true" : "false"} />
          {t("This PC")}
        </h2>
        <span className="ud-window">{t("Last {{count}} min", { count: minutes })}</span>
      </header>

      <div className="ud-meters">
        <section className="ud-meter" aria-label={t("CPU")}>
          <div className="ud-meter-top">
            <h3 className="ud-label">{t("CPU")}</h3>
            <span className="ud-big" data-testid="usage-report-cpu">
              {formatCpuPercent(report.pcCpu, language)}
            </span>
          </div>
          <UsageChart
            kind="cpu"
            pc={history.map((s) => s.pcCpu)}
            roblox={history.map((s) => s.robloxCpu)}
            max={100}
          />
          <dl className="ud-legend">
            <div>
              <dt>
                <i aria-hidden="true" data-tone="roblox" />
                {robloxLabel}
              </dt>
              <dd>{formatCpuPercent(report.clientsCpu, language)}</dd>
            </div>
            <div>
              <dt>
                <i aria-hidden="true" data-tone="rest" />
                {t("Everything else, MultiAlt included")}
              </dt>
              <dd>{formatCpuPercent(report.restCpu, language)}</dd>
            </div>
          </dl>
        </section>

        <section className="ud-meter" aria-label={t("RAM")}>
          <div className="ud-meter-top">
            <h3 className="ud-label">{t("RAM")}</h3>
            <span className="ud-big" data-testid="usage-report-ram">
              {report.pcRamUsedMb === null ? "—" : formatGb(report.pcRamUsedMb, language)}
              {report.pcRamTotalMb ? (
                <span className="ud-big-of"> / {formatGb(report.pcRamTotalMb, language, 0)} GB</span>
              ) : null}
            </span>
          </div>
          <UsageChart
            kind="ram"
            pc={history.map((s) => s.pcRamMb)}
            roblox={history.map((s) => s.robloxRamMb)}
            max={ramTotal}
          />
          <div className="ud-split" data-testid="usage-report-ram-split" aria-hidden="true">
            {split ? (
              <>
                <span data-tone="roblox" style={{ flexGrow: split.roblox }} />
                <span data-tone="rest" style={{ flexGrow: split.rest }} />
                <span data-tone="free" style={{ flexGrow: split.free }} />
              </>
            ) : null}
          </div>
          <dl className="ud-legend">
            <div>
              <dt>
                <i aria-hidden="true" data-tone="roblox" />
                {robloxLabel}
              </dt>
              <dd>{ramSub(report.clientsRamMb)}</dd>
            </div>
            <div>
              <dt>
                <i aria-hidden="true" data-tone="rest" />
                {t("Rest of the PC")}
              </dt>
              <dd>{ramSub(report.restRamMb)}</dd>
            </div>
            {report.pcRamTotalMb !== null && report.pcRamUsedMb !== null ? (
              <div>
                <dt>
                  <i aria-hidden="true" data-tone="free" />
                  {t("Available")}
                </dt>
                <dd>{ramSub(Math.max(0, report.pcRamTotalMb - report.pcRamUsedMb))}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      </div>

      {report.rows.length === 0 ? (
        <p className="ud-empty">{t("No Roblox client is open.")}</p>
      ) : (
        <section className="ud-accounts" data-testid="usage-report-accounts" aria-label={t("Heaviest first")}>
          <div className="ud-accounts-head" aria-hidden="true">
            <span>{t("Heaviest first")}</span>
            <span>{t("CPU")}</span>
            <span>{t("RAM")}</span>
          </div>
          <ul className="ud-rows">
            {report.rows.map((row) => {
              const name = label(row.account, `User ID: ${row.userId}`);
              const cpu = formatCpuPercent(row.cpuPercent, language);
              const ram = formatMemoryReading(row.ramMb, language);
              return (
                <li
                  key={row.userId}
                  className="ud-row"
                  data-testid={`usage-report-row-${row.userId}`}
                  aria-label={`${name}: ${t("CPU")} ${cpu}, ${t("RAM")} ${ram}`}
                >
                  <span className="ud-who">
                    <span className="ud-avatar">
                      {row.account ? (
                        <AccountAvatar account={row.account} size="stack" />
                      ) : (
                        <span className="ud-avatar-none">
                          <User size={12} strokeWidth={1.8} aria-hidden="true" />
                        </span>
                      )}
                    </span>
                    <span className="ud-name">{name}</span>
                  </span>
                  <span className="ud-cell">
                    <UsageBar tone="cpu" fraction={barFraction(row.cpuPercent, cpuMax)} />
                    <span className="ud-value">{cpu}</span>
                  </span>
                  <span className="ud-cell">
                    <UsageBar tone="ram" fraction={barFraction(row.ramMb, ramMax)} />
                    <span className="ud-value">{ram}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <footer className="ud-foot">
        <button type="button" className="ud-open" data-testid="usage-report-open-session" onClick={() => store.setActivePage("session")}>
          {t("Open the Session")}
          <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" className="ud-open-arrow" />
        </button>
      </footer>
    </div>
  );
}
