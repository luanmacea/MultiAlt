import { useStore } from "../store";
import { useTr } from "../i18n/text";
import { accountLabel } from "../utils/accountName";
import { decidePlay, type PlayAction } from "../utils/accountStatus";
import { isPendingInQueue } from "../utils/closedClients";
import { useAccountLiveState, useLastPlace } from "./useAccountLiveState";
import { useJoinOnlineWarning as useOnlineJoinPrompt } from "./useJoinOnlineWarning";
import { resolveRootPlace } from "./useRootPlace";

/**
 * O Play de uma conta na lista (card e linha). O que ele faz sai de
 * `decidePlay` (utils/accountStatus.ts); aqui só se executa, pelos mesmos
 * caminhos que o resto do app já usa:
 *
 * - entrar num jogo é o `joinServer` de sempre (fila, avisos no log do launch,
 *   recentes) — nada novo que possa recusar um launch (regra nº 1). A única
 *   pergunta é a do aviso de conta online, a mesma da Choose Game;
 * - "mostrar a janela" é o `focusRobloxClient` da Sessão;
 * - "tentar agora" é o `retryAutoReconnect` da Sessão;
 * - sem jogo conhecido, abre a Choose Game com a conta selecionada.
 *
 * Entrar no último jogo abre sempre o place **raiz** do jogo
 * (`resolveRootPlace`), nunca o place cru do histórico: ele pode ser um
 * sub-place de teleporte em que o Roblox não deixa entrar (teste de
 * 13/11/2026: o cliente parou 7 min em "Launching experience" no "Life
 * Sentence (New Player)"). Sem resposta, abre a Choose Game com a conta — não
 * é recusa: a pessoa joga com um clique ali.
 */
export function usePlayAccount(userId: number): { action: PlayAction; play: () => Promise<void> } {
  const store = useStore();
  const t = useTr();
  const confirmJoinOnline = useOnlineJoinPrompt();
  const live = useAccountLiveState(userId);
  const lastPlace = useLastPlace(userId);
  const action = decidePlay({
    live,
    running: store.launchedByProgram.has(userId),
    queued: isPendingInQueue(store.launchQueue, userId),
    reconnect: store.autoReconnect?.find((entry) => entry.userId === userId) ?? null,
    closed: store.closedClients?.get(userId) ?? null,
    lastPlaceId: lastPlace?.placeId ?? null,
  });

  async function play(): Promise<void> {
    switch (action.kind) {
      case "busy":
        return;
      case "focus": {
        let ok = false;
        try {
          ok = await store.focusRobloxClient(userId);
        } catch {
          ok = false;
        }
        if (!ok) store.addToast(t("Could not bring that Roblox window to the front."), "info");
        return;
      }
      case "retry": {
        let ok = false;
        try {
          ok = await store.retryAutoReconnect(userId);
        } catch {
          ok = false;
        }
        if (!ok) {
          const account = store.accounts.find((a) => a.UserID === userId);
          store.addToast(
            t("{{name}} is no longer being reconnected.", { name: accountLabel(account, store, userId) }),
            "info"
          );
        }
        return;
      }
      case "rejoin":
        if (!(await confirmJoinOnline([userId]))) return;
        // Recusa e falha já saem pelo próprio `joinServer` (barra de status, log).
        await store.joinServer(userId, { ...action.target, askRobloxUpdate: true });
        return;
      case "join": {
        const root = await resolveRootPlace(action.placeId);
        if (!root) {
          chooseGame();
          return;
        }
        if (!(await confirmJoinOnline([userId]))) return;
        await store.joinServer(userId, { ...action.target, placeId: String(root), askRobloxUpdate: true });
        return;
      }
      case "choose":
        chooseGame();
        return;
    }
  }

  function chooseGame(): void {
    store.selectSingle(userId);
    store.setChooseGameOpen(true);
  }

  return { action, play };
}
