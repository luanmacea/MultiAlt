// O acesso remoto está ligado? Para o ícone da barra lateral (Remote access).
// Arquivo público: na build grátis não pergunta nada ao backend (o comando
// nem existe lá) e devolve sempre `false`. Na PRO lê o `phone_remote_status`
// na montagem, a cada `phone-remote-changed` e a cada 15 s.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IS_PRO_BUILD } from "../../pro/edition";

const POLL_MS = 15_000;

export function useRemoteAccessOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!IS_PRO_BUILD) return;
    let disposed = false;
    const read = () => {
      invoke<{ enabled?: boolean } | null>("phone_remote_status")
        .then((s) => {
          if (!disposed) setOn(s?.enabled === true);
        })
        .catch(() => {
          // Sem licença conferida ou backend fechando: fica como estava.
        });
    };
    read();
    const unlisten = listen("phone-remote-changed", read).catch(() => () => {});
    const timer = window.setInterval(read, POLL_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      void unlisten.then((fn) => fn());
    };
  }, []);
  return on;
}
