import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { Copy, TriangleAlert } from "lucide-react";
import type { UnsavedAccount } from "../../types";

/**
 * Aviso de conta criada e não guardada (fiscalização v3, F-08).
 *
 * O criador de contas e o gerador fazem a conta nascer no Roblox antes de
 * gravá-la. Se a gravação recusa (backup restaurado sem reiniciar, cofre
 * trancado, antivírus segurando o arquivo), a conta existe e não está na lista:
 * conta criada pelo app não tem e-mail, então a senha que some não volta. O
 * backend grava usuário, senha e cookie no arquivo de resgate e **só depois**
 * manda o evento `account-not-saved`; este aviso mostra usuário e senha, com
 * copiar, até a pessoa fechar.
 *
 * Aparece em dois lugares: no alto do app (o gerador roda com o diálogo
 * fechado) e dentro do diálogo New Accounts (que cobre o alto do app).
 */
export function UnsavedAccountsNotice() {
  const t = useTr();
  const store = useStore();
  const accounts = store.unsavedAccounts;

  if (accounts.length === 0) return null;

  function copy(account: UnsavedAccount) {
    navigator.clipboard?.writeText(`${account.username}\t${account.password}`).then(
      () => store.addToast(t("Username and password copied")),
      () => store.addToast(t("Could not copy"))
    );
  }

  return (
    <div role="alert" data-tone="danger" className="app-banner">
      <TriangleAlert size={14} strokeWidth={1.9} className="app-banner-icon" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <span>
          {t(
            "These accounts were created on Roblox but did not make it into the account list. Copy each username and password now. Then restart the app, import the rescue file in Add > Import Accounts > Import with cookies and delete the file: it is not encrypted."
          )}
        </span>
        <ul className="mt-1.5 space-y-1.5">
          {accounts.map((account, index) => (
            <li key={`${account.username}-${index}`} className="rounded-md border theme-border p-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
                <span>
                  <span className="font-sans theme-muted">{t("Username")}: </span>
                  {account.username}
                </span>
                <span>
                  <span className="font-sans theme-muted">{t("Password")}: </span>
                  {account.password}
                </span>
                <button type="button" className="app-banner-action" onClick={() => copy(account)}>
                  <Copy size={11} strokeWidth={1.5} aria-hidden="true" />
                  {t("Copy")}
                </button>
              </div>
              <span className="app-banner-detail">
                {account.rescueFile
                  ? t("Rescue file: {{path}}", { path: account.rescueFile })
                  : t("The rescue file could not be written ({{error}}). This screen is the only copy of the password.", {
                      error: account.rescueError ?? "",
                    })}
              </span>
              <span className="app-banner-detail">{t("Reason: {{reason}}", { reason: account.reason })}</span>
            </li>
          ))}
        </ul>
      </div>
      <button type="button" className="app-banner-action self-start" onClick={store.dismissUnsavedAccounts}>
        {t("I copied them")}
      </button>
    </div>
  );
}
