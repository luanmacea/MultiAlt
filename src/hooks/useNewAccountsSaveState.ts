import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { NewAccountsSaveState } from "../types";

/**
 * Lê uma vez, ao montar, se as contas novas podem ser gravadas agora e se ficou
 * um arquivo de resgate (fiscalização v3, F-08). `null` enquanto não chegou ou
 * quando não deu para ler: quem usa trata isso como "pode" — a recusa de
 * verdade continua no backend, no começo de cada lote.
 */
export function useNewAccountsSaveState(): NewAccountsSaveState | null {
  const [state, setState] = useState<NewAccountsSaveState | null>(null);
  useEffect(() => {
    let disposed = false;
    invoke<NewAccountsSaveState>("get_new_accounts_save_state")
      .then((s) => {
        if (!disposed && s) setState(s);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  return state;
}
