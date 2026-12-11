import { useTr } from "../../i18n/text";
import { useSessionTally } from "../../hooks/useSessionTally";
import type { AfkStatus } from "../../store";
import { formatDuration } from "../../utils/sessionHistory";
import { PanelSection } from "./AfkShell";
import { afkFirstPressWaitsForIdle, formatAfkCountdown } from "./clicks/useClicksController";

/**
 * Estatísticas do Modo AFK no painel da direita (onda 4 do lote RAM+): tempo total e a corrida
 * mais longa desde que o app abriu, envios da corrida de agora, rejoins (Auto Rejoin que deu certo
 * e contas que a reconexão trouxe de volta) e o próximo ciclo. Em memória, sem pedido novo ao
 * backend: lê o retrato do Modo AFK que a tela já tem e os contadores de `useSessionTally`.
 */
export function AfkStatsSection({ status, nowMs }: { status: AfkStatus | null; nowMs: number }) {
  const t = useTr();
  const { tally, afk } = useSessionTally(nowMs);
  const running = status?.active === true;
  const hasRun = afk.totalMs > 0 || running;

  if (!hasRun) {
    return (
      <PanelSection title={t("Stats")} testId="afk-stats">
        <p data-testid="afk-stats-empty" className="afk-row-hint">
          {t("Stats appear once AFK Mode has run.")}
        </p>
      </PanelSection>
    );
  }

  const accounts = running ? (status?.accounts ?? []) : [];
  const sends = accounts.reduce((sum, a) => sum + a.sends, 0);
  const next = accounts.length > 0 ? Math.min(...accounts.map((a) => a.nextSendAtMs)) : null;
  const rows: Array<[string, string, string]> = [
    ["total", t("Total time"), formatDuration(afk.totalMs)],
    ["longest", t("Longest session"), formatDuration(afk.longestMs)],
    ["sends", t("Sends"), String(sends)],
    ["rejoins", t("Rejoins"), String(tally.rejoins)],
    [
      "next",
      t("Next cycle"),
      afkFirstPressWaitsForIdle(status) ? t("when idle") : formatAfkCountdown(next, nowMs, (status?.intervalSeconds ?? 0) * 1000),
    ],
  ];
  return (
    <PanelSection title={t("Stats")} testId="afk-stats">
      <dl className="space-y-1 text-[12.5px]">
        {rows.map(([key, label, value]) => (
          <div key={key} data-testid={`afk-stat-${key}`} className="flex items-baseline justify-between gap-3">
            <dt className="theme-muted">{label}</dt>
            <dd data-testid={`afk-stat-${key}-value`} className="font-medium tabular-nums text-[var(--panel-fg)]">
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </PanelSection>
  );
}
