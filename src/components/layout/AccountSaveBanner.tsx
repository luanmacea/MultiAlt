import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { HardDriveDownload } from "lucide-react";
import { ACCOUNT_SAVE_FAILURE_EVENT, type AccountSaveFailure } from "../../types";
import { useTr } from "../../i18n/text";

/**
 * Faixa vermelha de gravação das contas que falhou (RAM+ item B, 05/12/2026).
 *
 * Antes, uma gravação que falhava virava no máximo um toast de quem pediu a
 * mudança — e gravações de fundo (Auto Rejoin marcando uso, cookie girado,
 * novo login) falhavam caladas. A faixa fica até o backend dizer que gravou de
 * novo (evento com `null`). Ele também tenta sozinho com espera crescente e grava
 * o pendente ao fechar; "Retry" só adianta a tentativa.
 *
 * Componente autossuficiente (pergunta e ouve sozinho), como o `SafeModeBanner`.
 */
export function AccountSaveBanner() {
  const t = useTr();
  const [failure, setFailure] = useState<AccountSaveFailure | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Resposta que chega depois de um evento é mais velha que ele: descarta.
  const events = useRef(0);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    const before = events.current;
    void invoke<AccountSaveFailure | null>("account_save_failure")
      .then((current) => {
        if (!disposed && events.current === before) setFailure(current ?? null);
      })
      .catch(() => {});
    listen<AccountSaveFailure | null>(ACCOUNT_SAVE_FAILURE_EVENT, (e) => {
      events.current += 1;
      setFailure(e.payload ?? null);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!failure) return null;

  const reason = (() => {
    switch (failure.code) {
      case "diskFull":
        return t("the disk is full");
      case "noPermission":
        return t("Windows did not allow writing the file (read-only, or blocked by an antivirus)");
      case "fileBusy":
        return t("another program is holding the file");
      case "verifyFailed":
        return t("the saved file did not read back the same");
      default:
        return t("the file could not be written");
    }
  })();

  const retry = async () => {
    setRetrying(true);
    const before = events.current;
    try {
      await invoke("retry_account_save");
      // O evento limpa a faixa; isto cobre o caso de ele não chegar. Se um evento
      // chegou durante a chamada, ele é mais novo e vale ele (auditoria).
      if (events.current === before) setFailure(null);
    } catch {
      // Continua falhando: a faixa fica, com o motivo que o evento mandar.
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div role="alert" data-tone="danger" className="app-banner items-center">
      <HardDriveDownload size={14} strokeWidth={1.9} className="app-banner-icon" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <span>{t("Your accounts were not saved: {{reason}}. MultiAlt keeps trying.", { reason })}</span>
        <span className="app-banner-detail">{failure.path}</span>
        {failure.detail ? <span className="app-banner-detail">{failure.detail}</span> : null}
      </div>
      <button type="button" className="app-banner-action" onClick={() => void retry()} disabled={retrying}>
        {t("Retry")}
      </button>
    </div>
  );
}
