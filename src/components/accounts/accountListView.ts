import { invoke } from "@tauri-apps/api/core";
import { tr } from "../../i18n/text";
import { useStore } from "../../store";

/**
 * Como a lista de contas é desenhada (`General.AccountListView`): `cards`
 * (grade de cards com a foto, como os amigos no site do Roblox) ou `list`
 * (linhas com colunas).
 *
 * Pedido do dono (14/10/2026): no monitor grande a linha cheia deixa quase
 * toda a largura vazia. Desde o redesign (12/11/2026) a grade é o padrão de
 * quem nunca escolheu (PRODUCT.md, "Accounts screen"); quem escolheu a lista
 * continua nela — a escolha gravada não é tocada.
 */
export type AccountListView = "list" | "cards";

export function normalizeAccountListView(raw: string | null | undefined): AccountListView {
  return (raw ?? "").trim().toLowerCase() === "list" ? "list" : "cards";
}

export function useAccountListView(): [AccountListView, (view: AccountListView) => void] {
  const store = useStore();
  const view = normalizeAccountListView(store.settings?.General?.AccountListView);
  const set = (next: AccountListView) => {
    invoke("update_setting", { section: "General", key: "AccountListView", value: next })
      .then(() => store.reloadSettings())
      .catch((e) => store.addToast(tr("Could not save: {{error}}", { error: String(e) })));
  };
  return [view, set];
}
