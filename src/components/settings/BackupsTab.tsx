import { useState, useCallback, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { TEST_BUILD_LABEL, titleVersion } from "../../buildInfo";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, Archive, Download, FolderOpen, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { timeAgo, type AccountRestorePreview, type BackupEntry, type BackupsInfo, type RestoreReport } from "../../types";
import { Button } from "../ui/Button";
import {
  SettingRow,
  SettingsCallout,
  SettingsChip,
  SettingsChoice,
  SettingsChoices,
  SettingsPane,
} from "./settingsLayout";
import { hydrateGameLists, pauseGameListsMirror } from "../server-list/gameListsSync";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { useConfirm as useAskConfirmation, usePrompt } from "../../hooks/usePrompt";
import { BackupAccountsTxtRow } from "./BackupAccountsTxtRow";
import { SettingsGroup } from "./SettingsGroup";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/**
 * A versão que o backup grava (pedido do dono, 26/10/2026): a mesma do título
 * da janela — "v2.4.0" na release, "v2.3.0-beta + test 41e0cba" no build de
 * teste. Sem ela (`undefined`), o backend usa a do pacote.
 */
async function currentAppVersion(): Promise<string | undefined> {
  const version = await getVersion().catch(() => null);
  return titleVersion(version, TEST_BUILD_LABEL) ?? undefined;
}

/** "3h ago" / "just now" — `timeAgo` devolve só o intervalo cru. */
function relativeLabel(iso: string, t: ReturnType<typeof useTr>): string {
  const ago = timeAgo(iso);
  if (ago === "never") return t("unknown date");
  if (ago === "now" || ago === "just now") return t("just now");
  return t("{{ago}} ago", { ago });
}

/** Data absoluta para o `title`; devolve o valor cru quando o backend mandar lixo. */
function absoluteDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

/** Mínimo da senha do export — o mesmo do Pass Lock e do backend. */
const MIN_EXPORT_PASSWORD_CHARS = 8;

/** Como o arquivo do export sai: com senha (padrão, recomendado) ou legível. */
type ExportProtection = "password" | "none";

/**
 * "Export accounts" (ideia 38). Sem Pass Lock o zip de backup leva a chave do
 * aparelho junto — quem tem o zip tem as contas — e não abre em outro PC. Este
 * arquivo volta pelo import de sempre (Import › Import Old Account Data), em
 * qualquer instalação. O backend grava em `exports/` e abre o Explorer no
 * arquivo: o app não tem diálogo de salvar.
 *
 * A pessoa escolhe na hora (pedido do dono, 13/11/2026): **com senha** (o
 * padrão — só a senha abre o arquivo) ou **sem senha** (o `AccountData.json`
 * legível: quem pega o arquivo leva as contas). Sem senha o aviso é vermelho, a
 * gravação pede confirmação e nenhuma senha vai ao backend — trocar de opção
 * esquece a que foi digitada.
 */
function ExportAccountsCard() {
  const t = useTr();
  const store = useStore();
  const confirm = useAskConfirmation();
  const [open, setOpen] = useState(false);
  const [protection, setProtection] = useState<ExportProtection>("password");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ path: string; unprotected: boolean } | null>(null);

  function forgetPasswords() {
    setPassword("");
    setConfirmation("");
  }

  function close() {
    setOpen(false);
    setProtection("password");
    forgetPasswords();
    setProblem(null);
  }

  function choose(next: ExportProtection) {
    forgetPasswords();
    setProblem(null);
    setProtection(next);
  }

  async function runExport(command: () => Promise<string>, unprotected: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      const path = await command();
      setSaved({ path: path ?? "", unprotected });
      close();
      store.addToast(t("Accounts exported"), "success");
    } catch (err) {
      setProblem(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleExport(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (protection === "none") {
      const ok = await confirm(
        t(
          "Export your accounts without a password? Anyone who gets the file gets the accounts: every cookie and saved password in it can be read."
        ),
        true,
        { confirmLabel: t("Export without a password") }
      );
      if (!ok) return;
      // Sem argumento nenhum: este caminho não tem senha para mandar.
      await runExport(() => invoke<string>("export_accounts_without_password"), true);
      return;
    }
    // Mesmo trim do backend (e do Pass Lock): espaço em volta não conta.
    if (password.trim().length < MIN_EXPORT_PASSWORD_CHARS) {
      setProblem(t("The password must be at least {{n}} characters.", { n: MIN_EXPORT_PASSWORD_CHARS }));
      return;
    }
    if (password !== confirmation) {
      setProblem(t("The passwords do not match."));
      return;
    }
    await runExport(() => invoke<string>("export_accounts_with_password", { password }), false);
  }

  // Formulário embaixo da linha (o mesmo desenho das linhas da página): a
  // escolha da proteção, as duas senhas (ou o aviso vermelho) e Cancel/Export.
  const form = open ? (
    <form onSubmit={(e) => void handleExport(e)} className="max-w-[460px] space-y-3">
      <SettingsChoices label={t("File protection")}>
        <SettingsChoice
          checked={protection === "password"}
          onSelect={() => choose("password")}
          title={t("Protect with a password (recommended)")}
          description={t("Opens on any PC with this password. Without it, nobody can read the file.")}
        />
        <SettingsChoice
          checked={protection === "none"}
          onSelect={() => choose("none")}
          title={t("No password")}
          description={t("Anyone can open the file, on any PC.")}
        />
      </SettingsChoices>
      {protection === "password" ? (
        <>
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-semibold text-[var(--ink)]">{t("Export password")}</span>
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="ui-field"
              autoFocus
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-semibold text-[var(--ink)]">{t("Confirm password")}</span>
            <input
              type="password"
              autoComplete="new-password"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              className="ui-field"
            />
          </label>
          <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
            {t("This password cannot be recovered. Keep it somewhere safe, apart from the file.")}
          </p>
        </>
      ) : (
        <SettingsCallout tone="danger">
          <strong className="font-semibold">{t("Anyone who gets this file gets your accounts.")}</strong>{" "}
          {t(
            "It holds every account's cookie and saved password, readable by anyone. Don't send it, upload it or keep it in a synced folder like OneDrive or Google Drive, and delete it once the accounts are imported."
          )}
        </SettingsCallout>
      )}
      {problem && (
        <div role="alert" className="set-callout set-callout-danger my-0">
          {problem}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={close}>
          {t("Cancel")}
        </Button>
        <Button size="sm" variant={protection === "none" ? "danger" : "tinted"} type="submit" disabled={busy}>
          {busy ? t("Exporting...") : protection === "none" ? t("Export without a password") : t("Export")}
        </Button>
      </div>
    </form>
  ) : null;

  const savedNote = saved ? (
    <div role="status" className="set-callout set-callout-ok my-0 block">
      <div>{t("Saved to:")}</div>
      <div className="font-mono text-[12px] break-all">{saved.path}</div>
      {saved.unprotected && (
        <div className="mt-1 font-medium text-[var(--status-invalid-ink)]">
          {t("This file is not protected. Delete it once the accounts are imported on the other PC.")}
        </div>
      )}
    </div>
  ) : null;

  return (
    <SettingRow
      label={t("Take your accounts to another PC")}
      description={
        <>
          <span className="block">{t("Saves your accounts to a file you can bring to another PC.")}</span>
          <span className="block">
            {t(
              "To bring them back, use Import Accounts › Bring in an old account file, and type the password if the file has one."
            )}
          </span>
        </>
      }
      control={
        !open ? (
          <Button
            size="sm"
            onClick={() => {
              setSaved(null);
              setOpen(true);
            }}
          >
            <Download size={14} strokeWidth={2} aria-hidden="true" />
            {t("Export accounts")}
          </Button>
        ) : undefined
      }
      below={form || savedNote ? (
        <div className="space-y-3">
          {form}
          {savedNote}
        </div>
      ) : undefined}
    />
  );
}

/**
 * Seção **Backups** da página Settings. Até 03/10/2026 era um diálogo
 * (`BackupsDialog`) aberto por um botão "Manage" em Misc > Data — escondido
 * demais para algo tão importante. O conteúdo é o mesmo (criar, listar,
 * restaurar, apagar; restaurar e apagar pedem confirmação), sem a moldura de
 * modal.
 *
 * A página monta todas as seções de uma vez e esconde as outras com
 * `display: none`; por isso `active`: a pasta de backups só é lida quando a
 * seção aparece, e de novo a cada vez que ela volta a aparecer.
 *
 * **PRO** (`backups`, 14/11/2026): criar, restaurar e apagar backups. A build
 * grátis lista os que já existem (nada é apagado nem reescrito — regra E do
 * dono) e mostra cada botão no lugar, com o selo, levando ao upgrade. Exportar
 * as contas na hora continua grátis, e as contas de todos os backups saem num
 * `.txt` (`BackupAccountsTxtRow`, grátis desde 21/11/2026).
 */
export function BackupsTab({ active }: { active: boolean }) {
  const t = useTr();
  const store = useStore();
  const confirm = useAskConfirmation();
  const prompt = usePrompt();

  const [entries, setEntries] = useState<BackupEntry[]>([]);
  const [info, setInfo] = useState<BackupsInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState(null as string | null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [report, setReport] = useState<RestoreReport | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [list, meta] = await Promise.all([
        invoke<BackupEntry[]>("list_backups"),
        invoke<BackupsInfo>("backups_info"),
      ]);
      // O backend já devolve do mais recente para o mais antigo; reordenamos
      // por data para a lista não depender disso.
      const sorted = [...(list ?? [])].sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
      );
      setEntries(sorted);
      setInfo(meta ?? null);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    setReport(null);
    setError(null);
    void refresh();
  }, [active, refresh]);

  useEffect(() => {
    if (!active) return;
    const unlisten = listen("backup-restored", () => {
      void refresh();
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [active, refresh]);

  async function handleCreate() {
    if (!IS_PRO_BUILD) {
      openUpgradeDialog("backups");
      return;
    }
    const appVersion = await currentAppVersion();
    // O rótulo é opcional: string vazia cria sem rótulo, cancelar aborta.
    const label = await prompt(t("Name this backup (optional)"), "");
    if (label === null) return;
    setCreating(true);
    try {
      await invoke<BackupEntry>("create_backup", { label: label.trim() || null, appVersion });
      setError(null);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setCreating(false);
    }
  }

  async function handleRestore(entry: BackupEntry) {
    if (!IS_PRO_BUILD) {
      openUpgradeDialog("backups");
      return;
    }
    // Antes de perguntar, a conta do que acontece com as contas (e2e da PRO,
    // 21/11/2026): a confirmação dizia só "serão substituídas", e restaurar um
    // backup antigo voltava as senhas guardadas para as de outubro. O backend
    // preserva as senhas de qualquer jeito; aqui a pessoa fica sabendo.
    let preview: AccountRestorePreview | null = null;
    let previewFailed = false;
    try {
      preview = (await invoke<AccountRestorePreview>("preview_backup_restore", { id: entry.id })) ?? null;
    } catch {
      previewFailed = true;
    }
    const ok = await confirm(
      [
        t('Restore "{{label}}"? A safety backup of the current data is created first.', { label: entryTitle(entry) }),
        ...restoreAccountNotes(preview, previewFailed),
        // As configurações voltam junto (e2e da PRO, 21/11/2026: um backup de
        // outubro religou o webhook do Discord e pôs o isolamento em Full).
        t("Settings, scripts and themes go back to this backup's, Discord alerts and isolation level included: check Settings afterwards."),
      ].join(" "),
      true
    );
    if (!ok) return;
    setBusyId(entry.id);
    // O espelho dos favoritos para durante a restauração: uma gravação que
    // chegasse depois dela poria a lista de antes por cima do RAMGameLists.json
    // restaurado. Volta na hidratação do fim, que junta o restaurado com o local.
    await pauseGameListsMirror();
    try {
      const result = await invoke<RestoreReport>("restore_backup", {
        id: entry.id,
        appVersion: await currentAppVersion(),
      });
      setReport(result ?? null);
      setError(null);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      void hydrateGameLists();
      setBusyId(null);
    }
  }

  async function handleDelete(entry: BackupEntry) {
    const ok = await confirm(
      t('Delete backup "{{label}}"? This cannot be undone.', { label: entryTitle(entry) }),
      true
    );
    if (!ok) return;
    setBusyId(entry.id);
    try {
      await invoke<boolean>("delete_backup", { id: entry.id });
      setError(null);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenFolder() {
    try {
      await invoke("open_backups_folder");
    } catch (e) {
      store.addToast(String(e));
    }
  }

  function entryTitle(entry: BackupEntry): string {
    return entry.label || entry.fileName;
  }

  /**
   * Um motivo de reinício do relatório. O backend manda códigos (`código` ou
   * `código:detalhe`, ver `RESTART_*` em commands/backups.rs) desde que as
   * frases em português dele apareceram na tela em inglês (e2e da PRO,
   * 21/11/2026). Código desconhecido aparece como veio.
   */
  function restartReasonText(reason: string): string {
    const at = reason.indexOf(":");
    const code = at < 0 ? reason : reason.slice(0, at);
    const detail = at < 0 ? "" : reason.slice(at + 1);
    switch (code) {
      case "reload":
        return t("Restart the app so {{file}} is read again. Until then the app keeps the previous values in memory.", { file: detail });
      case "accounts-encrypted":
        return t("The restored account file is encrypted: restart the app to open it with that backup's password or key. Until then your accounts are read-only.");
      case "accounts-plain-with-password":
        return t("The restored account file is not encrypted, but this session uses a password: restart the app before changing accounts. Until then your accounts are read-only.");
      case "accounts-reload-failed":
        return t("The restored account file could not be read again ({{detail}}). Restart the app.", { detail });
      case "accounts-inspect-failed":
        return t("The restored account file could not be checked ({{detail}}). Restart the app.", { detail });
      case "vault-key-restored":
        return t("The account key file (AccountData.key) was restored: restart the app before changing accounts. Until then your accounts are read-only.");
      default:
        return reason;
    }
  }

  /**
   * As frases da confirmação sobre as contas. A restauração junta as contas
   * (não troca o arquivo): apelido, grupo e campos voltam do backup, as contas
   * que só ele tem entram, as de agora que ele não tem ficam e a senha guardada
   * de agora fica (a do backup vai para o histórico) — ver "Backups" em
   * docs/features/accounts.md. Sem a comparação, não se promete o que volta.
   */
  function restoreAccountNotes(preview: AccountRestorePreview | null, failed: boolean): string[] {
    if (failed) {
      return [t("Could not compare this backup's accounts with yours. Your current passwords stay as they are either way.")];
    }
    if (preview?.accountsHeldBack) {
      return [t("This backup's accounts can't be opened with your current password or key, so your accounts will not be restored. Everything else will.")];
    }
    const notes = [
      t("Accounts come back with this backup's nicknames and groups, accounts that are only in this backup are added, and your current saved passwords are kept."),
    ];
    const summary = preview?.accounts;
    if (summary && summary.passwordsKept > 0) {
      notes.push(
        t("Saved passwords that differ from this backup: {{n}}. The backup's go to each account's password history.", {
          n: summary.passwordsKept,
        })
      );
    }
    if (summary && summary.accountsKept > 0) {
      notes.push(t("Accounts you have now that are not in this backup: {{n}}. They are kept.", { n: summary.accountsKept }));
    }
    return notes;
  }

  // O relatório traz só o id do backup; o nome do arquivo vem da lista.
  const restoredName = report
    ? entries.find((e) => e.id === report.backupId)?.fileName ?? report.backupId
    : "";

  return (
    <SettingsPane>
      <p className="set-heading-hint mt-1">
        {t("A backup keeps a copy of your accounts, settings, scripts and themes.")}{" "}
        {t("Restoring replaces the files in your data folder.")}
      </p>

      <SettingsGroup id="backups-data-folder" title={t("Data folder")}>
      {/* Onde os dados moram e as duas ações da seção. */}
      <SettingRow
        label={
          <span className="block font-mono text-[12.5px] font-medium break-all" title={info?.dir ?? ""}>
            {info?.dir || "—"}
          </span>
        }
        description={info ? <>{t("{{n}} backups", { n: info.count })} · {formatBytes(info.totalBytes)}</> : undefined}
        control={
          <>
            <Button size="sm" onClick={() => void handleOpenFolder()} title={t("Open backups folder")}>
              <FolderOpen size={14} strokeWidth={2} aria-hidden="true" />
              {t("Open folder")}
            </Button>
            <Button size="sm" variant="tinted" onClick={() => void handleCreate()} disabled={creating}>
              <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
              {creating ? t("Creating...") : t("Create backup")}
              <ProBadge feature="backups" />
            </Button>
          </>
        }
      />

      {info?.portable && (
        <SettingsCallout tone="amber">
          {t(
            "Portable mode: your data lives next to the executable. Moving or updating the app can leave it behind — keep a backup before you move it."
          )}
        </SettingsCallout>
      )}

      {/*
        O zip leva o `AccountData.key` — sem ele o backup não restaura —,
        então sem senha quem tem o zip tem a chave. A decisão foi manter a
        chave no zip **com este aviso**, e ele tem que estar onde o backup é
        criado: a tela de criptografia, onde também está, só abre sozinha
        para quem ainda não tem contas. Com senha o `.key` não existe e o
        zip sai protegido por ela. `null` (não deu para saber) avisa.
        Auditoria A-04 (20/11/2026): o embrulho da chave sem senha depende do
        nome do PC e do usuário, então o zip abre em outro PC para quem sabe
        os dois. O aviso ficou curto e diz o que fazer: guardar o backup como
        uma senha, ou pôr senha no cofre.
      */}
      {store.accountsEncrypted !== true && (
        <SettingsCallout tone="amber">
          {t(
            "Without a password on your accounts, anyone who gets a backup file may be able to open them, even on another PC. Keep your backups as safe as a password, or set one in Settings > Privacy & security > Change account protection."
          )}
        </SettingsCallout>
      )}

      </SettingsGroup>
      <SettingsGroup id="backups-move-to-another-pc" title={t("Move to another PC")}>
      <ExportAccountsCard />

      {error && (
        <div role="alert" className="set-callout set-callout-danger">
          {error}
        </div>
      )}

      {report && (
        <div role="status" className="set-callout set-callout-ok block space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold">{t("Backup restored")}</span>
            <Button size="sm" variant="ghost" iconOnly onClick={() => setReport(null)} title={t("Dismiss")} aria-label={t("Dismiss")}>
              <X size={14} strokeWidth={2} />
            </Button>
          </div>
          <div className="font-mono text-[12px] break-all">{t("Restored from {{file}}", { file: restoredName })}</div>
          {report.safetyBackupId ? (
            <div className="font-mono text-[12px] break-all">
              {t("Safety backup of your previous data: {{id}}", { id: report.safetyBackupId })}
            </div>
          ) : (
            <div className="font-medium text-[var(--status-launching-ink)]">
              {t("No safety backup could be created for the replaced data.")}
            </div>
          )}
          {report.restored.length > 0 && (
            <div className="text-[var(--ink-muted)]">{t("Replaced: {{files}}", { files: report.restored.join(", ") })}</div>
          )}
          {report.accounts && report.accounts.passwordsKept > 0 && (
            <div>
              {t("Saved passwords kept: {{n}}. The backup's passwords went to the password history.", {
                n: report.accounts.passwordsKept,
              })}
            </div>
          )}
          {report.accounts && report.accounts.accountsKept > 0 && (
            <div>{t("Accounts kept that were not in the backup: {{n}}", { n: report.accounts.accountsKept })}</div>
          )}
          {report.accountsHeldBack && (
            <div className="font-medium text-[var(--status-launching-ink)]">
              {t("This backup's accounts could not be opened, so your accounts were not restored.")}
            </div>
          )}
          {report.skipped.length > 0 && (
            <div className="font-medium text-[var(--status-launching-ink)]">
              {t("Skipped: {{files}}", { files: report.skipped.join(", ") })}
            </div>
          )}
          {report.requiresRestart ? (
            <div className="set-callout set-callout-amber mb-0">
              <AlertTriangle size={15} strokeWidth={2} aria-hidden="true" className="set-callout-icon" />
              <div className="set-callout-body">
                <strong className="font-semibold">{t("Restart required")}</strong>
                {" — "}
                {t("Close and reopen the app so the restored data is loaded.")}
                {/* Um motivo por linha: cada um já é uma frase com ponto final, e
                    juntá-los com "; " dava ".;" (e2e da PRO, 21/11/2026). */}
                {report.restartReasons.length > 0 && (
                  <ul className="list-disc ps-4">
                    {report.restartReasons.map((reason) => (
                      <li key={reason}>{restartReasonText(reason)}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            report.accountsReloaded && (
              <div className="text-[var(--ink-muted)]">{t("Your accounts were reloaded, no restart needed.")}</div>
            )
          )}
        </div>
      )}

      </SettingsGroup>
      <SettingsGroup id="backups-saved-backups" title={t("Saved backups")}>
      {IS_PRO_BUILD ? null : (
        <p className="set-heading-hint flex flex-wrap items-center gap-2" data-testid="backups-pro-hint">
          <ProBadge />
          {t("Creating and restoring backups is a PRO feature. The backups you already have stay here, and you can still delete them.")}
        </p>
      )}
      {/*
        Grátis nas duas builds (pedido do dono, 21/11/2026): as contas de todos
        os backups num .txt, para nenhuma ficar presa num backup que só a PRO
        restaura.
      */}
      <BackupAccountsTxtRow hasBackups={entries.length > 0} />

      {loading && entries.length === 0 && !error && (
        <div className="set-loading py-8">{t("Loading backups...")}</div>
      )}

      {!loading && entries.length === 0 && (
        <div className="mt-2 rounded-[var(--round-card)] border border-dashed border-[var(--hairline-strong)] px-4 py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
          {t("No backups yet. Create one before moving the app or editing your accounts.")}
        </div>
      )}

      {entries.length > 0 && (
        <ul className="mt-1">
          {entries.map((entry) => {
            const busy = busyId === entry.id;
            return (
              <li key={entry.id} data-testid={`backup-${entry.id}`} className="set-row">
                <div className="set-row-text">
                  <div className="flex min-w-0 items-center gap-2">
                    <Archive size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--ink-dim)]" />
                    <span className="set-row-label truncate">{entryTitle(entry)}</span>
                    {entry.automatic && <SettingsChip>{t("Automatic")}</SettingsChip>}
                    {!entry.valid && <SettingsChip tone="danger">{t("Invalid")}</SettingsChip>}
                  </div>
                  <div
                    className="mt-1 flex items-center gap-2 truncate text-[12.5px] text-[var(--ink-muted)]"
                    title={absoluteDate(entry.createdAt)}
                  >
                    <span>{relativeLabel(entry.createdAt, t)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(entry.sizeBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span title={entry.files.join(", ")}>{t("{{n}} files", { n: entry.files.length })}</span>
                    {entry.appVersion ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span title={t("MultiAlt version that made this backup")}>{entry.appVersion}</span>
                      </>
                    ) : null}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--ink-dim)]">{entry.fileName}</div>
                </div>
                <div className="set-row-control">
                  <Button
                    size="sm"
                    onClick={() => void handleRestore(entry)}
                    disabled={!entry.valid || busy}
                    title={
                      entry.valid
                        ? t("Restore this backup")
                        : t("This backup is damaged and cannot be restored")
                    }
                  >
                    <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                    {t("Restore")}
                    <ProBadge feature="backups" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    onClick={() => void handleDelete(entry)}
                    disabled={busy}
                    title={t("Delete this backup")}
                    aria-label={t("Delete this backup")}
                    className="text-[var(--status-invalid-ink)] hover:!text-[var(--status-invalid-ink)]"
                  >
                    <Trash2 size={15} strokeWidth={1.75} />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      </SettingsGroup>
    </SettingsPane>
  );
}