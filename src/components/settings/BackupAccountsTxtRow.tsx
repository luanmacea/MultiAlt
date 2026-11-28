import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileText } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import type { BackupAccountsExport, BackupTxtEntry } from "../../types";
import { Button } from "../ui/Button";
import { SettingRow } from "./settingsLayout";
import { useConfirm as useAskConfirmation, usePrompt } from "../../hooks/usePrompt";
import { lockErrorText } from "../../utils/inactivityLock";

/** O backend recusa sem a senha do app quando ela existe (`APP_PASSWORD_REQUIRED`). */
const APP_PASSWORD_REQUIRED = "APP_PASSWORD_REQUIRED";

/**
 * "Accounts in your backups" (pedido do dono, 21/11/2026): criar e restaurar
 * backups virou PRO, e quem tinha backups não pode sentir que precisa pagar
 * para ter as próprias contas. Este botão é **grátis nas duas builds**: o
 * backend lê todos os backups e grava um `.txt` com um bloco por backup
 * (`# Backup N: ...`) e as contas dele em `nome:senha:cookie`, a linha que o
 * Import Accounts lê (as linhas `#` ele pula).
 *
 * O arquivo é legível: antes de gravar, o aviso (com confirmação) e, se o app
 * tem senha, a senha. Quem escreve o arquivo é o backend, em `exports/`, e o
 * Explorer abre nele: as senhas e os cookies nunca passam pela tela
 * (auditoria A-03). Backup que não abre aparece no resultado, com o motivo.
 */
export function BackupAccountsTxtRow({ hasBackups }: { hasBackups: boolean }) {
  const t = useTr();
  const store = useStore();
  const confirm = useAskConfirmation();
  const prompt = usePrompt();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<BackupAccountsExport | null>(null);

  const askPassword = () =>
    prompt(t("Enter the app password to export the accounts."), "", { masked: true });

  async function handleExport() {
    if (busy) return;
    const ok = await confirm(
      t(
        "This file is not protected: anyone who gets it can log in to these accounts. Keep it private and delete it after importing. Export now?"
      ),
      true,
      { confirmLabel: t("Export") }
    );
    if (!ok) return;
    let password: string | null = null;
    if (store.accountsEncrypted === true) {
      password = await askPassword();
      if (password === null) return;
    }
    setBusy(true);
    setProblem(null);
    setResult(null);
    try {
      for (;;) {
        try {
          setResult(await invoke<BackupAccountsExport>("export_backup_accounts_txt", { password }));
          return;
        } catch (err) {
          // A tela não sabia que o app tem senha (estado ainda não carregado):
          // pede agora e tenta de novo, uma vez.
          if (String(err).includes(APP_PASSWORD_REQUIRED) && password === null) {
            password = await askPassword();
            if (password === null) return;
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      setProblem(lockErrorText(String(err), t));
    } finally {
      setBusy(false);
    }
  }

  function whyNot(entry: BackupTxtEntry): string | null {
    const file = entry.label || entry.fileName;
    if (entry.status === "locked") {
      return t("Not exported from {{file}}: it is locked with a password or key from another time or another PC.", { file });
    }
    if (entry.status === "damaged") {
      return t("Not exported from {{file}}: the file is damaged.", { file });
    }
    return null;
  }

  const notExported = result ? result.backups.map(whyNot).filter((line): line is string => line !== null) : [];

  const below =
    problem || result ? (
      <div className="space-y-2">
        {problem && (
          <div role="alert" className="set-callout set-callout-danger my-0">
            {problem}
          </div>
        )}
        {result && (
          <div role="status" className="set-callout set-callout-ok my-0 block space-y-1">
            {result.path ? (
              <>
                <div>{t("Accounts exported: {{n}}", { n: result.accounts })}</div>
                <div>{t("Saved to:")}</div>
                <div className="font-mono text-[12px] break-all">{result.path}</div>
                <div className="font-medium text-[var(--status-invalid-ink)]">
                  {t("This file is not protected. Delete it once the accounts are imported.")}
                </div>
              </>
            ) : (
              <div>{t("Your backups have no accounts to export.")}</div>
            )}
            {notExported.map((line) => (
              <div key={line} className="font-medium text-[var(--status-launching-ink)]">
                {line}
              </div>
            ))}
          </div>
        )}
      </div>
    ) : undefined;

  return (
    <SettingRow
      label={t("Accounts in your backups")}
      description={t(
        "Saves the accounts of every backup to a .txt file, one block per backup, as name:password:cookie. To bring them back, paste the lines into Import Accounts. Free in every edition."
      )}
      control={
        <Button size="sm" onClick={() => void handleExport()} disabled={!hasBackups || busy}>
          <FileText size={14} strokeWidth={2} aria-hidden="true" />
          {busy ? t("Exporting...") : t("Export as .txt")}
        </Button>
      }
      below={below}
    />
  );
}
