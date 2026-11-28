import { invoke } from "@tauri-apps/api/core";
import { useMemo, useRef, useState } from "react";
import { useStore } from "../../store";
import { File as FileIcon, ShieldAlert } from "lucide-react";
import { useConfirm } from "../../hooks/usePrompt";
import { accountLabel, maskAccountName } from "../../utils/accountName";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";

/**
 * "Import Passwords (CSV)" (ideia 66): o export de um gerenciador de senhas
 * (Chrome, Bitwarden, 1Password, Firefox) ou `username,password[,userId]`.
 *
 * Caminho que grava senha — regras do CLAUDE.md ("Senha guardada nunca se
 * perde"), todas no backend (`data/accounts/password_import.rs`):
 * - a prévia (`preview_password_import`) diz o que cada linha faria e **não
 *   devolve senha nenhuma**;
 * - só conta que já está salva, casada pelo ID ou pelo username exato;
 * - `apply_password_import` refaz o casamento com as contas de agora e grava
 *   só as contas marcadas aqui, pelo `replace_password` (a de antes vai para o
 *   histórico).
 *
 * O texto do arquivo fica só na memória deste diálogo, até fechar.
 */

export type PasswordImportStatus =
  | "add"
  | "replace"
  | "same"
  | "older"
  | "noMatch"
  | "mismatch"
  | "conflict"
  | "duplicate"
  | "emptyPassword"
  | "notRoblox"
  | "invalid";

export interface PasswordImportRow {
  line: number;
  username: string;
  userId: number | null;
  status: PasswordImportStatus;
}

interface PasswordImportSummary {
  saved: number;
  skipped: number;
}

/** Só estas gravam; o resto é explicado e pulado. */
export function rowWrites(status: PasswordImportStatus): boolean {
  return status === "add" || status === "replace";
}

type Translate = ReturnType<typeof useTr>;

export function statusText(status: PasswordImportStatus, t: Translate): string {
  switch (status) {
    case "add":
      return t("Will be saved (no password saved yet)");
    case "replace":
      return t("Will replace the saved one (the old one goes to the history)");
    case "same":
      return t("Already saved");
    case "older":
      return t("Skipped: this app already had this password before; the saved one is newer");
    case "noMatch":
      return t("Skipped: no saved account with this username or ID");
    case "mismatch":
      return t("Skipped: the ID and the username are of different accounts");
    case "conflict":
      return t("Skipped: the file has different passwords for this account");
    case "duplicate":
      return t("Skipped: repeats an earlier line");
    case "emptyPassword":
      return t("Skipped: no password on this line");
    case "notRoblox":
      return t("Skipped: a login for another site");
    case "invalid":
      return t("Skipped: the user ID is not a number");
  }
}

export function PasswordCsvImport({ onDone }: { onDone: (message: string) => void }) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const t = useTr();
  const confirm = useConfirm();
  const store = useStore();
  const pickFile = () => fileInputRef.current?.click();
  const [fileName, setFileName] = useState("");
  const [csv, setCsv] = useState("");
  const [rows, setRows] = useState<PasswordImportRow[] | null>(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  const shown = (name: string) => maskAccountName(name, store.hideUsernames, store.hiddenNameLetters);
  const accountName = (userId: number) =>
    accountLabel(
      store.accounts.find((a) => a.UserID === userId),
      store
    );

  async function readFile(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    setRows(null);
    setError("");
    setChosen(new Set());
    let text = "";
    try {
      text = await file.text();
    } catch (e) {
      setError(String(e));
      return;
    }
    setCsv(text);
    setBusy(true);
    try {
      const preview = await invoke<PasswordImportRow[]>("preview_password_import", { csv: text });
      const list = Array.isArray(preview) ? preview : [];
      setRows(list);
      setChosen(new Set(list.filter((r) => rowWrites(r.status) && r.userId != null).map((r) => r.userId as number)));
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }

  const writable = useMemo(() => (rows ?? []).filter((r) => rowWrites(r.status) && r.userId != null), [rows]);
  const replacing = writable.filter((r) => r.status === "replace" && chosen.has(r.userId as number)).length;

  function toggle(userId: number) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  async function apply() {
    const ids = writable.map((r) => r.userId as number).filter((id) => chosen.has(id));
    if (ids.length === 0 || busy) return;
    const ok = await confirm(
      replacing > 0
        ? t(
            "Save the passwords of {{count}} account(s)? {{replacing}} of them already have a saved password: it moves to the account's password history, it is not lost. Nothing changes on Roblox.",
            { count: ids.length, replacing }
          )
        : t("Save the passwords of {{count}} account(s)? Nothing changes on Roblox.", { count: ids.length })
    );
    if (!ok) return;
    setBusy(true);
    try {
      const summary = await invoke<PasswordImportSummary>("apply_password_import", { csv, userIds: ids });
      await store.loadAccounts().catch(() => {});
      setCsv("");
      setRows(null);
      setChosen(new Set());
      setFileName("");
      const counts = { saved: summary?.saved ?? 0, skipped: summary?.skipped ?? 0 };
      onDone(
        counts.skipped > 0
          ? t("Saved {{saved}} password(s). {{skipped}} changed since the preview and were left as they were.", counts)
          : t("Saved {{saved}} password(s).", counts)
      );
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  }

  return (
    <>
      <p className="imp-lead">
        {t(
          "Choose a CSV exported from your password manager, or a file with username,password (and optionally the user ID) per line. Only accounts already in this app get a password; no account is created."
        )}
      </p>
      <div className="set-callout set-callout-amber mb-0">
        <ShieldAlert size={15} strokeWidth={1.9} className="set-callout-icon" aria-hidden="true" />
        <div className="set-callout-body">
          <p>
            {t(
              "Nothing is saved until you confirm. A password that replaces a saved one moves to that account's password history. Delete the CSV after importing: it holds your passwords in plain text."
            )}
          </p>
        </div>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv,text/plain"
        className="hidden"
        aria-label={t("Choose a CSV file")}
        onChange={(e) => {
          void readFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        onClick={pickFile}
        onDrop={(e) => {
          e.preventDefault();
          void readFile(e.dataTransfer.files?.[0]);
        }}
        onDragOver={(e) => e.preventDefault()}
        disabled={busy}
        className="imp-drop mt-3"
      >
        <span className="add-opt-icon" aria-hidden="true">
          <FileIcon size={16} strokeWidth={1.9} />
        </span>
        <span className="min-w-0">
          <span className="block text-[13px] font-semibold text-[var(--ink)]">{t("Choose a CSV file")}</span>
          <span className="block text-[12px] text-[var(--ink-muted)]">{t("Pick a file or drop it here")}</span>
        </span>
      </button>
      <div className="imp-file">
        {fileName ? t("File: {{name}}", { name: fileName }) : t("Pick a file first")}
      </div>

      {error && <p className="dlg-error">{error}</p>}

      {rows && (
        <div className="dlg-stack mt-3">
          <p className="imp-lead">
            {rows.length === 0
              ? t("This file has no logins.")
              : t("{{count}} line(s) read, {{writable}} can be saved.", { count: rows.length, writable: writable.length })}
          </p>
          {rows.length > 0 && (
            <ul className="dlg-list au-list-tall" aria-label={t("Preview")}>
              {rows.map((row) => {
                const writes = rowWrites(row.status) && row.userId != null;
                return (
                  <li key={row.line} className="dlg-list-item pwi-row" data-status={row.status}>
                    {writes ? (
                      <input
                        type="checkbox"
                        className="ui-checkbox"
                        checked={chosen.has(row.userId as number)}
                        onChange={() => toggle(row.userId as number)}
                        aria-label={t("Save the password for {{name}}", { name: accountName(row.userId as number) })}
                      />
                    ) : (
                      <span className="ui-checkbox opacity-0" aria-hidden="true" />
                    )}
                    <span className="flex-1 min-w-0">
                      <span className="block truncate text-[var(--ink)]">
                        {row.userId != null ? accountName(row.userId) : shown(row.username) || t("Line {{n}}", { n: row.line })}
                      </span>
                      <span className="block truncate text-[12px] text-[var(--ink-muted)]">
                        {t("Line {{n}}", { n: row.line })} · {statusText(row.status, t)}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <div>
            <Button variant="tinted" onClick={apply} disabled={busy || chosen.size === 0}>
              {busy ? t("Saving...") : t("Save {{count}} password(s)", { count: writable.filter((r) => chosen.has(r.userId as number)).length })}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
