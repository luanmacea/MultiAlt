import { useCallback } from "react";
import { useConfirm } from "../../hooks/usePrompt";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { accountLabel } from "../../utils/accountName";

/**
 * A pergunta antes de fechar clientes ("Close all clients" na linha do resumo
 * da Session e "Close selected" na barra das marcadas): sempre pergunta, uma
 * vez para o lote. O diálogo lista as contas (as cinco primeiras e "and N
 * more"), marca as abertas pelo site e o botão diz quantos clientes fecha.
 * Devolve se a pessoa confirmou; quem chama é que fecha.
 */
export function useConfirmCloseClients(): (userIds: number[]) => Promise<boolean> {
  const t = useTr();
  const store = useStore();
  const confirm = useConfirm();
  return useCallback(
    async (userIds: number[]) => {
      if (userIds.length === 0) return false;
      const nameFor = (id: number) =>
        accountLabel(
          store.accounts.find((a) => a.UserID === id),
          store,
          id
        );
      const lines = userIds.map((id) =>
        store.adoptedClients.has(id) ? t("{{name}} (opened from the website)", { name: nameFor(id) }) : nameFor(id)
      );
      const details =
        lines.length > 5 ? [...lines.slice(0, 5), t("and {{count}} more", { count: lines.length - 5 })] : lines;
      const website = userIds.filter((id) => store.adoptedClients.has(id)).length;
      const note =
        website === 0
          ? undefined
          : website === 1
            ? t("Includes 1 client opened from the Roblox website.")
            : t("Includes {{count}} clients opened from the Roblox website.", { count: website });
      return confirm(t("Close the Roblox client of these accounts?"), true, {
        confirmLabel:
          userIds.length === 1 ? t("Close 1 client") : t("Close {{count}} clients", { count: userIds.length }),
        details,
        note,
      });
    },
    [confirm, store, t]
  );
}
