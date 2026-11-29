import { useState } from "react";
import { Info } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useNewAccountsSaveState } from "../../hooks/useNewAccountsSaveState";

/**
 * Lembrete do arquivo de resgate na abertura (fiscalização v3, F-08).
 *
 * Quando uma conta nasceu no Roblox e não pôde ser gravada, o backend a deixou
 * em `AccountData.unsaved-accounts.txt`, ao lado dos dados, em texto puro. Se
 * o arquivo ainda existe ao abrir o app, este aviso calmo diz como trazer as
 * contas de volta e pede para apagar o arquivo depois. Só mostra o caminho: o
 * conteúdo (senhas, cookies) nunca passa pela tela nem pelo log.
 */
export function RescueFileReminder() {
  const t = useTr();
  const state = useNewAccountsSaveState();
  // Guarda QUAL arquivo foi dispensado (não um sim/não zerado por efeito): um arquivo novo volta a
  // aparecer, e o clique em "Dismiss" não corre contra o efeito que zerava a escolha (29/11/2026).
  const [dismissedFile, setDismissedFile] = useState<string | null>(null);
  const rescueFile = state?.rescueFile ?? null;

  if (!rescueFile || dismissedFile === rescueFile) return null;

  return (
    <div role="status" data-tone="info" className="app-banner">
      <Info size={14} strokeWidth={1.9} className="app-banner-icon" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <span>
          {t(
            "Some accounts created earlier did not make it into the account list and are waiting in a rescue file. To add them, use Add > Import Accounts > Import with cookies and pick this file. Once they are in the list, delete the file: it is not encrypted."
          )}
        </span>
        <span className="app-banner-detail">{t("Rescue file: {{path}}", { path: rescueFile })}</span>
      </div>
      <button type="button" className="app-banner-action self-start" onClick={() => setDismissedFile(rescueFile)}>
        {t("Dismiss")}
      </button>
    </div>
  );
}
