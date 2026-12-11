// Faixa da barra do topo, em todas as telas (06/12/2026, lote de referência,
// frente A; dono: compacta; centralizada, com o Anti-AFK como interruptor
// visível e o Organizar janelas como botão de verdade). Só quatro coisas: contas em jogo, CPU/RAM do PC,
// chave do Anti-AFK e Organizar janelas. Texto, nunca caixa de KPI (DESIGN.md).
// Fica fora de qualquer `data-window-drag`: clicar aqui não arrasta a janela.
import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Keyboard, LayoutGrid } from "lucide-react";
import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import { IS_PRO_BUILD } from "../../../pro/edition";
import { isWindowsPlatform } from "../../../utils/platform";
import { useSystemUsage } from "../../../hooks/useSystemUsage";
import { formatCpuPercent } from "../../accounts/AccountUsage";
import { arrangeWindowsNow } from "../../window-management/arrange";
import { Tooltip } from "../../ui/Tooltip";
import { afkCoverage, arrangeArgs, quickAfkConfig } from "./quickActions";
import { useAccountLabel } from "../../../hooks/useAccountLabel";
import { UsageReportPanel } from "./UsageReportPanel";
import { useHoverClose } from "../../ui/hoverClose";
import { recordUsage, useUsageFeed } from "./usageFeed";
import type { SystemUsage } from "../../../types";

function ramText(usage: SystemUsage | null): string | null {
  if (!usage || usage.ramUsedMb == null || usage.ramTotalMb == null || usage.ramTotalMb <= 0) return null;
  return `${(usage.ramUsedMb / 1024).toFixed(1)}/${Math.round(usage.ramTotalMb / 1024)} GB`;
}

export function SessionStrip() {
  const t = useTr();
  const store = useStore();
  const language = useTranslation().i18n.language;
  const isWindows = isWindowsPlatform(store.platformCapabilities);
  const usage = useSystemUsage(true);
  const [arranging, setArranging] = useState(false);
  const count = store.launchedByProgram.size;
  const afkOn = store.afkStatus?.active === true;
  // Ligado sem cobrir todas as contas em jogo: a chave diz "1/3" e a dica diz quem ficou de fora.
  const coverage = afkCoverage(store.afkStatus, store.launchedByProgram);
  const label = useAccountLabel();
  // O relatório abre com o mouse ou o foco no resumo; fecha ao sair, no Esc.
  // Sai do resumo → fecha só depois de um respiro: o relatório fica 6 px abaixo,
  // e atravessar esse vão não pode fechá-lo (dono, 07/12/2026).
  const report = useHoverClose();
  const reportOpen = report.open;
  const reportId = useId();
  const hostRef = useRef<HTMLDivElement>(null);
  // Histórico do gráfico: uma amostra por leitura que a faixa já faz (nenhuma
  // leitura nova), guardado só em memória (usageFeed.ts), aberto ou não o
  // relatório; a faixa da página Session lê o mesmo.
  const clientUsageRef = useRef(store.clientUsage);
  clientUsageRef.current = store.clientUsage;
  useEffect(() => {
    recordUsage(usage, clientUsageRef.current);
  }, [usage]);
  const { history } = useUsageFeed();
  useEffect(() => {
    if (!reportOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") report.closeNow();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [reportOpen, report.closeNow]);

  const accountsText = count === 1 ? t("1 in game") : t("{{count}} in game", { count });
  const cpu = usage?.cpuPercent != null ? formatCpuPercent(usage.cpuPercent, language) : null;
  const ram = ramText(usage);
  const parts = [accountsText, cpu ? t("CPU {{cpu}}", { cpu }) : null, ram ? t("RAM {{ram}}", { ram }) : null].filter(
    (p): p is string => !!p,
  );

  const toggleAfk = () => {
    if (afkOn) {
      void store.stopAfkMode().catch(() => {});
      return;
    }
    const next = quickAfkConfig(store.settings?.Afk, [...store.launchedByProgram], IS_PRO_BUILD);
    if (next.kind === "noAccounts") store.addToast(t("No account is open to keep in game."), "info");
    else if (next.kind === "openAfkPage") store.setActivePage("afk");
    // O store já avisa sucesso e erro (showError): nada de toast próprio.
    else void store.startAfkMode(next.config).catch(() => {});
  };

  const arrange = async () => {
    if (arranging) return;
    setArranging(true);
    try {
      const monitors = await invoke<{ index: number }[]>("list_display_monitors").catch(() => []);
      const args = arrangeArgs(
        (Array.isArray(monitors) ? monitors : []).map((m) => m.index),
        store.settings?.General,
      );
      await arrangeWindowsNow(store, args.monitorIndices, args.gap);
    } finally {
      setArranging(false);
    }
  };

  const uncoveredNames = coverage.uncovered
    .map((id) => label(store.accounts.find((a) => a.UserID === id), `User ID: ${id}`))
    .join(", ");
  const coverageText = coverage.partial
    ? t("Anti-AFK {{covered}}/{{total}}", { covered: coverage.covered, total: coverage.total })
    : null;
  // Parcial: duas linhas na dica, quem ficou de fora e depois a ação.
  const afkLabel = coverage.partial ? (
    <>
      <span className="block">{t("Not covered by Anti-AFK: {{names}}", { names: uncoveredNames })}</span>
      <span className="block">{t("Anti-AFK is on: click to stop")}</span>
    </>
  ) : afkOn
      ? t("Anti-AFK is on: click to stop")
      : t("Turn on Anti-AFK for the open accounts");

  return (
    <div data-testid="titlebar-session-strip" className="tb-strip">
      <div
        ref={hostRef}
        className="tb-report-host"
        data-testid="titlebar-usage-host"
        onMouseEnter={report.enter}
        onMouseLeave={report.leave}
        onFocus={report.openNow}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) report.closeNow();
        }}
      >
        <button
          type="button"
          data-testid="titlebar-summary"
          aria-expanded={reportOpen}
          aria-controls={reportOpen ? reportId : undefined}
          onClick={() => store.setActivePage("session")}
          aria-label={`${parts.join(" · ")}. ${t("Open the Session")}`}
          className="tb-strip-btn tb-strip-summary"
        >
          <span aria-hidden="true" className="tb-strip-dot" data-live={count > 0 ? "true" : "false"} />
          <span className="tb-strip-text tabular-nums max-[75rem]:hidden">{parts.join(" · ")}</span>
          <span className="tabular-nums min-[75.0625rem]:hidden">{count}</span>
        </button>
        {/* Sem `title` no resumo: a dica nativa "Open the Session" cobria o
            topo do relatório. O painel tem o seu botão no rodapé. */}
        {reportOpen ? <UsageReportPanel id={reportId} usage={usage} history={history} anchorRef={hostRef} /> : null}
      </div>
      {isWindows && (
        <>
          <Tooltip content={afkLabel} side="bottom" delayMs={500}>
            <button
              type="button"
              role="switch"
              data-testid="titlebar-anti-afk"
              data-tour="titlebar-afk"
              aria-checked={afkOn}
              aria-label={t("Anti-AFK")}
              aria-description={coverage.partial ? `${coverageText}. ${t("Not covered by Anti-AFK: {{names}}", { names: uncoveredNames })}` : undefined}
              onClick={toggleAfk}
              className="tb-strip-btn tb-strip-afk"
              data-on={afkOn ? "true" : "false"}
              data-partial={coverage.partial ? "true" : undefined}
            >
              <Keyboard size={13} strokeWidth={1.8} aria-hidden="true" />
              <span className="max-[60rem]:hidden" data-testid="titlebar-anti-afk-label">
                {coverageText ?? t("Anti-AFK")}
              </span>
              {/* Janela estreita: o nome some (a chave encolhe antes do título), mas o "1/3" fica. */}
              {coverage.partial ? (
                <span className="tabular-nums min-[60.0625rem]:hidden" aria-hidden="true">
                  {coverage.covered}/{coverage.total}
                </span>
              ) : null}
              <span aria-hidden="true" className="ui-switch tb-strip-switch" data-on={afkOn ? "true" : "false"} />
            </button>
          </Tooltip>
          <Tooltip content={t("Arrange the Roblox windows in the saved grid")} side="bottom" delayMs={500}>
            <button
              type="button"
              data-testid="titlebar-arrange"
              data-tour="titlebar-arrange"
              aria-label={t("Arrange windows")}
              aria-busy={arranging || undefined}
              disabled={arranging}
              onClick={() => void arrange()}
              className="tb-strip-btn tb-strip-action"
            >
              <LayoutGrid size={13} strokeWidth={1.8} aria-hidden="true" />
              <span className="max-[60rem]:hidden">{t("Arrange windows")}</span>
            </button>
          </Tooltip>
        </>
      )}
    </div>
  );
}
