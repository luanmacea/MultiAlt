import { useCallback } from "react";
import { useStore } from "../../store";
import { useConfirm } from "../../hooks/usePrompt";
import { useTr } from "../../i18n/text";
import { groupLabel } from "../../types";
import { accountLabel } from "../../utils/accountName";
import { lockedGroupIn, mainAccountAmong } from "../../utils/accountListPrefs";

/**
 * As travas dos botões do usuário na lista de contas (lote RAM+, onda 1):
 *
 * - **Conta principal**: "Close every Roblox client" e "Restart client"
 *   perguntam antes quando o cliente da principal vai junto; "Remove" diz que
 *   ela está entre as removidas na pergunta que já fazia. Só nos botões: as funções do store (que o Auto Rejoin, os presets
 *   e os scripts também chamam) não perguntam nada — o launch nunca espera
 *   resposta (regra nº 1).
 * - **Grupo trancado**: remover conta de um grupo trancado pela lista é
 *   recusado com o motivo (destrancar no cabeçalho do grupo).
 */
export function useAccountGuards() {
  const store = useStore();
  const confirm = useConfirm();
  const t = useTr();

  /** `true` = pode seguir. Sem a principal entre `userIds`, segue sem perguntar. */
  const confirmMainAccount = useCallback(
    async (userIds: Iterable<number>, action: "close" | "restart"): Promise<boolean> => {
      const main = mainAccountAmong(store.accounts, userIds);
      if (!main) return true;
      const name = accountLabel(main, store);
      const question =
        action === "close"
          ? t("This closes the client of your main account, {{name}}, too. Close it?", { name })
          : t("This restarts the client of your main account, {{name}}. Restart it?", { name });
      return confirm(question, true);
    },
    [store, confirm, t]
  );

  /**
   * Remover: a frase que vai **dentro** da pergunta que já existe (sem uma
   * segunda janela) quando a principal está entre as removidas. `""` sem ela.
   */
  const mainAccountRemoveNote = useCallback(
    (userIds: Iterable<number>): string => {
      const main = mainAccountAmong(store.accounts, userIds);
      return main ? t("Your main account, {{name}}, is one of them.", { name: accountLabel(main, store) }) : "";
    },
    [store, t]
  );

  /** `true` = pode remover. Grupo trancado: avisa e recusa. */
  const allowRemoveFromLockedGroups = useCallback(
    (userIds: Iterable<number>): boolean => {
      const locked = lockedGroupIn(store.accounts, userIds, store.lockedGroups ?? new Set());
      if (!locked) return true;
      store.addToast(t("{{group}} is locked. Unlock it in its header to remove its accounts.", { group: groupLabel(locked, t) }));
      return false;
    },
    [store, t]
  );

  return { confirmMainAccount, mainAccountRemoveNote, allowRemoveFromLockedGroups };
}
