import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { useSessionTally } from "../../hooks/useSessionTally";
import { overviewText } from "../../utils/sessionTally";
import { SessionNowActions } from "./SessionNowActions";

/** Hora do dia, no formato do idioma do sistema ("14:02"). */
function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * A visão geral da página Session numa linha de texto (direção de tela do lote RAM+: número vira
 * texto, nunca caixa de KPI): quantas contas jogando, quantas abrindo e o que aconteceu desde que
 * o app abriu. Os contadores são em memória (`useSessionTally`); "em jogo" e "abrindo" saem dos
 * mesmos dados das listas logo abaixo. À direita, "AFK Mode" e "Close all clients" (`SessionNowActions`),
 * nas três visões da aba Now.
 */
export function SessionOverviewLine() {
  const t = useTr();
  const store = useStore();
  const { tally } = useSessionTally();
  const opening = (store.launchQueue?.entries ?? []).filter((e) => e.state === "queued" || e.state === "launching").length;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <p data-testid="session-overview" data-tour="session-overview" className="min-w-0 text-[12.5px] theme-muted tabular-nums">
        {overviewText({ tally, inGame: store.launchedByProgram.size, opening, tr: t, formatTime: clock })}
      </p>
      <SessionNowActions />
    </div>
  );
}
