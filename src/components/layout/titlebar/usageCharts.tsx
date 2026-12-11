// O gráfico curto e a barra do relatório de uso da barra do topo
// (UsageReportPanel), num arquivo próprio para a faixa da página Session usar
// os mesmos (06/12/2026): um desenho só, nada copiado. Classes `ud-*` no index.css.
import type { CSSProperties } from "react";
import { useTr } from "../../../i18n/text";
import { sparkline } from "./usageHistory";

const CHART_W = 300;
const CHART_H = 56;

export function UsageChart({
  pc,
  roblox,
  max,
  kind,
  testIdPrefix = "usage-chart",
}: {
  pc: readonly (number | null)[];
  roblox: readonly (number | null)[];
  max: number;
  kind: "cpu" | "ram";
  /** Outro dono (a faixa da página Session) tem os seus test ids. */
  testIdPrefix?: string;
}) {
  const t = useTr();
  const pcPath = sparkline(pc, CHART_W, CHART_H, max);
  const robloxPath = sparkline(roblox, CHART_W, CHART_H, max);
  return (
    <div className="ud-chart" data-testid={`${testIdPrefix}-${kind}`}>
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <line className="ud-grid" x1="0" x2={CHART_W} y1={CHART_H / 2} y2={CHART_H / 2} />
        <line className="ud-grid ud-grid-base" x1="0" x2={CHART_W} y1={CHART_H - 0.5} y2={CHART_H - 0.5} />
        {pcPath ? (
          <>
            <path className="ud-area ud-pc" d={pcPath.area} />
            <path className="ud-line ud-pc" d={pcPath.line} />
          </>
        ) : null}
        {robloxPath ? (
          <>
            <path className="ud-area ud-roblox" d={robloxPath.area} />
            <path className="ud-line ud-roblox" d={robloxPath.line} />
          </>
        ) : null}
      </svg>
      {!pcPath ? <span className="ud-chart-wait">{t("Collecting readings…")}</span> : null}
    </div>
  );
}

export function UsageBar({ fraction, tone }: { fraction: number; tone: "cpu" | "ram" }) {
  return (
    <span className="ud-bar" data-tone={tone} aria-hidden="true">
      <span className="ud-bar-fill" style={{ "--f": fraction } as CSSProperties} />
    </span>
  );
}

