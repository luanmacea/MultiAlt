import { useMemo, useState } from "react";
import { Coffee, PowerOff } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { useConfirmCloseClients } from "./useConfirmCloseClients";

/**
 * "AFK Mode" e "Close all clients (N)" na linha do resumo da Session › Now
 * ("4 in game · since 17:48: 4 launches"), à direita, nas três visões
 * (Simplified, Detailed e Compact). Até 07/12/2026 moravam no cabeçalho do
 * bloco "In game", que só a visão Simplified mostra (pedido do dono).
 *
 * Os dois valem para **todas** as contas em jogo. As marcadas na lista têm os
 * seus na barra das marcadas ("AFK Mode" e "Close selected"). Sem cliente
 * rodando, nada aparece.
 */
export function SessionNowActions() {
  const t = useTr();
  const store = useStore();
  const askClose = useConfirmCloseClients();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Mesma ordem da lista (contas conhecidas primeiro, depois IDs soltos).
  const runningIds = useMemo(() => {
    const running = store.launchedByProgram;
    const known = store.accounts.filter((a) => running.has(a.UserID)).map((a) => a.UserID);
    return [...known, ...[...running].filter((id) => !known.includes(id))];
  }, [store.accounts, store.launchedByProgram]);

  if (runningIds.length === 0) return null;

  /**
   * Abre o Modo AFK com as contas em jogo, sem ligar nada nem fechar cliente
   * (o Start de lá adota). Abre nos cliques AFK, a não ser que só o Auto Rejoin
   * esteja ligado.
   */
  function openAfkMode() {
    const onlyRejoinActive = !!store.bottingStatus?.active && !store.afkStatus?.active;
    store.openAfkMode({ tab: onlyRejoinActive ? "rejoin" : "clicks", targetUserIds: runningIds, adoptRunning: true });
  }

  /** Fecha só as contas da lista (`closeRobloxClients`), nunca cliente de fora dela. */
  async function closeAll() {
    setError(null);
    if (!(await askClose(runningIds))) return;
    setBusy(true);
    try {
      await store.closeRobloxClients(runningIds);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-tour="session-in-game-actions" className="ms-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
      <button
        type="button"
        onClick={openAfkMode}
        title={t(
          "Opens AFK Mode with these accounts: Auto Rejoin keeps them in the cycle without closing the clients that are already open."
        )}
        className="sidebar-btn-sm flex items-center gap-1.5 shrink-0"
      >
        <Coffee size={13} strokeWidth={1.5} aria-hidden="true" />
        {t("AFK Mode")}
      </button>
      <button
        type="button"
        onClick={() => void closeAll()}
        disabled={busy}
        title={t("Closes the Roblox client of every account in this list")}
        className="sidebar-btn-sm flex items-center gap-1.5 shrink-0 !text-red-400 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <PowerOff size={13} strokeWidth={1.5} aria-hidden="true" />
        {t("Close all clients ({{count}})", { count: runningIds.length })}
      </button>
      {error && (
        <p role="alert" className="basis-full text-end text-[11.5px] text-[var(--status-invalid-ink)]">
          {error}
        </p>
      )}
    </div>
  );
}
