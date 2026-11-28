import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import i18n, { normalizeLanguage } from "../i18n";
import { useTr } from "../i18n/text.ts";
import { Button } from "../components/ui/Button";
import { SettingsCallout, SettingsChoice, SettingsChoices } from "../components/settings/settingsLayout";
import {
  CHOICES,
  DEFAULT_CHOICE,
  canRun,
  formatBytes,
  needsConfirmation,
  problems,
  runArgs,
  type UninstallChoice,
  type UninstallItem,
  type UninstallOverview,
  type UninstallReport,
} from "./uninstallFlow";

/**
 * A tela de desinstalação (`MultiAlt.exe --uninstall`, janela `uninstall`):
 * escolher o que apagar, confirmar, apagar, tirar o programa. Backend em
 * src-tauri/src/uninstall/app.rs; regras em docs/features/uninstall.md.
 */

type Step = "choose" | "confirm" | "running" | "done";

const ITEM_LABELS: Record<UninstallItem, { label: string }> = {
  accountFile: { label: "Saved accounts and their key" },
  accountBackups: { label: "Backups (they contain your accounts)" },
  accountExports: { label: "Exported accounts and history" },
  browserProfiles: { label: "Browser logins" },
  legacyAccountFile: { label: "Old copies next to the program" },
  dataFolder: { label: "Data folder (settings, history, logs, caches)" },
  dataFile: { label: "App files in the data folder" },
  machineData: { label: "Roblox builds the app downloaded" },
  appCache: { label: "App cache (browser, Python, web view)" },
  windowState: { label: "Window positions" },
  emptyFolder: { label: "Empty folder" },
  licenseAnchor: { label: "License record" },
  autostart: { label: "Windows startup entry" },
};

const CHOICE_TEXT: Record<UninstallChoice, { title: string; description: string }> = {
  keepData: {
    title: "Keep my data",
    description: "Only the program is removed. Your accounts, settings and history stay on this PC, ready for a reinstall.",
  },
  accounts: {
    title: "Delete my accounts",
    description:
      "Deletes the saved accounts with their passwords and cookies, the backups and exports (they contain the accounts) and the browser logins. Settings and history stay.",
  },
  everything: {
    title: "Delete everything",
    description:
      "Deletes everything MultiAlt left on this PC: accounts, settings, history, logs, caches, the Roblox builds the app downloaded and the Windows startup entry. A reinstall starts clean.",
  },
};

function errorText(t: ReturnType<typeof useTr>, error: unknown): string {
  const code = String(error);
  if (code.includes("UNINSTALL_APP_STILL_OPEN")) return t("MultiAlt is still open. Close it from the tray icon (Exit) and try again.");
  if (code.includes("UNINSTALL_NOT_CONFIRMED")) return t("Confirm first that you understand this cannot be undone.");
  if (code.includes("UNINSTALL_BUSY")) return t("Already deleting. Wait a moment.");
  return t("Could not finish: {{error}}", { error: code });
}

export function UninstallWindow() {
  const t = useTr();
  const [overview, setOverview] = useState<UninstallOverview | null>(null);
  const [choice, setChoice] = useState<UninstallChoice>(DEFAULT_CHOICE);
  const [step, setStep] = useState<Step>("choose");
  const [understood, setUnderstood] = useState(false);
  const [report, setReport] = useState<UninstallReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manualRemoval, setManualRemoval] = useState(false);

  // `t` muda de identidade a cada render: a leitura não pode depender dele,
  // senão o efeito abaixo vira um laço de pedidos.
  const tRef = useRef(t);
  tRef.current = t;
  const load = useCallback(async () => {
    try {
      const next = await invoke<UninstallOverview>("uninstall_overview");
      setOverview(next);
      if (next.language) void i18n.changeLanguage(normalizeLanguage(next.language));
    } catch (e) {
      setError(errorText(tRef.current, e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Outra cópia aberta: a tela confere de novo até ela fechar.
  useEffect(() => {
    if (!overview?.otherInstanceRunning) return;
    const timer = window.setTimeout(() => void load(), 1500);
    return () => window.clearTimeout(timer);
  }, [overview, load]);

  const sizeOf = (c: UninstallChoice) => overview?.choices.find((x) => x.choice === c)?.bytes ?? 0;
  const itemsOf = (c: UninstallChoice) => overview?.choices.find((x) => x.choice === c)?.items ?? [];
  const otherOpen = overview?.otherInstanceRunning ?? true;

  async function run() {
    setError(null);
    setStep("running");
    try {
      const result = await invoke<UninstallReport>("uninstall_run", runArgs(choice, understood));
      setReport(result);
      setStep("done");
    } catch (e) {
      setError(errorText(t, e));
      setStep(needsConfirmation(choice) ? "confirm" : "choose");
      void load();
    }
  }

  async function removeProgram() {
    setError(null);
    try {
      const started = await invoke<boolean>("uninstall_remove_program");
      if (!started) setManualRemoval(true);
    } catch (e) {
      setError(errorText(t, e));
    }
  }

  function close() {
    void invoke("uninstall_close").catch(() => undefined);
  }

  function next() {
    if (needsConfirmation(choice)) {
      setUnderstood(false);
      setStep("confirm");
    } else {
      void run();
    }
  }

  return (
    <div className="flex h-screen flex-col gap-4 overflow-y-auto p-6" style={{ background: "var(--app-bg)", color: "var(--app-fg)" }}>
      <h1 className="text-lg font-semibold">{t("Uninstall MultiAlt")}</h1>

      {overview?.testMode ? (
        <SettingsCallout tone="info">
          {t("Test mode (RAM_DATA_DIR): only the test data folder is touched and the program is not removed.")}
        </SettingsCallout>
      ) : null}
      {overview?.otherInstanceRunning ? (
        <SettingsCallout tone="amber">
          {t("Waiting for MultiAlt to close. If it stays open, close it from the tray icon (Exit).")}
        </SettingsCallout>
      ) : null}
      {error ? <SettingsCallout tone="danger">{error}</SettingsCallout> : null}

      {step === "choose" ? (
        <>
          <p className="text-sm" style={{ color: "var(--panel-muted)" }}>
            {t("Choose what to delete from this PC. The program itself is removed at the end.")}
          </p>
          <SettingsChoices label={t("What to delete")}>
            {CHOICES.map((c) => (
              <SettingsChoice
                key={c}
                checked={choice === c}
                onSelect={() => setChoice(c)}
                title={t(CHOICE_TEXT[c].title)}
                description={`${t(CHOICE_TEXT[c].description)} ${
                  c === "keepData"
                    ? ""
                    : sizeOf(c) > 0
                      ? t("{{size}} on this PC.", { size: formatBytes(sizeOf(c)) })
                      : t("Nothing to delete.")
                }`.trim()}
              />
            ))}
          </SettingsChoices>
          {needsConfirmation(choice) && itemsOf(choice).length > 0 ? (
            <ul className="text-sm" aria-label={t("What will be deleted")}>
              {itemsOf(choice).map((item) => (
                <li key={item.item} className="flex justify-between gap-4 py-0.5">
                  <span>{t(ITEM_LABELS[item.item].label)}</span>
                  <span style={{ color: "var(--panel-muted)" }}>{formatBytes(item.bytes)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {choice === "keepData" && overview ? (
            <p className="text-sm" style={{ color: "var(--panel-muted)" }}>
              {t("Your data stays in {{path}}.", { path: overview.dataDir })}
            </p>
          ) : null}
          <p className="text-sm" style={{ color: "var(--panel-muted)" }}>
            {t("Roblox is never touched: its own install, settings and open clients stay as they are.")}
          </p>
          <div className="mt-auto flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              {t("Cancel")}
            </Button>
            <Button
              variant={needsConfirmation(choice) ? "danger" : "secondary"}
              disabled={!overview || otherOpen}
              onClick={next}
            >
              {t("Continue")}
            </Button>
          </div>
        </>
      ) : null}

      {step === "confirm" ? (
        <>
          <SettingsCallout tone="danger">
            <strong>{t("Saved passwords cannot be recovered.")}</strong>{" "}
            {t(
              "Accounts created by MultiAlt have no email, so Roblox support cannot recover them either. Write down any password you still need before you continue."
            )}
          </SettingsCallout>
          <p className="text-sm">{t(CHOICE_TEXT[choice].description)}</p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            {t("I understand that this cannot be undone")}
          </label>
          <div className="mt-auto flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setStep("choose")}>
              {t("Back")}
            </Button>
            <Button variant="danger" disabled={!canRun(choice, understood, otherOpen)} onClick={() => void run()}>
              {t("Delete and uninstall")}
            </Button>
          </div>
        </>
      ) : null}

      {step === "running" ? <p className="text-sm">{t("Deleting…")}</p> : null}

      {step === "done" && report ? (
        <>
          <p className="text-sm">
            {report.choice === "keepData"
              ? t("Your data was kept.")
              : t("{{count}} item(s) deleted.", { count: report.deleted })}
          </p>
          {report.keptSettingsRestore ? (
            <SettingsCallout tone="info">
              {t("Roblox was open, so the copy of your Roblox settings that MultiAlt still had to put back was kept.")}
            </SettingsCallout>
          ) : null}
          {problems(report).length > 0 ? (
            <SettingsCallout tone="amber">
              <div>{t("Some items could not be deleted:")}</div>
              <ul>
                {problems(report).map((p) => (
                  <li key={p.path} className="break-all">
                    {p.path}
                    {p.reason ? ` (${p.reason})` : ""}
                  </li>
                ))}
              </ul>
            </SettingsCallout>
          ) : null}
          {manualRemoval || !report.canRemoveProgram ? (
            <SettingsCallout tone="info">
              {t("To remove the program, open Windows Settings › Apps, find MultiAlt and choose Uninstall.")}
            </SettingsCallout>
          ) : null}
          <div className="mt-auto flex justify-end gap-2">
            {problems(report).length > 0 ? (
              <Button variant="ghost" onClick={() => void run()}>
                {t("Try again")}
              </Button>
            ) : null}
            {report.canRemoveProgram && !manualRemoval ? (
              <Button variant="danger" onClick={() => void removeProgram()}>
                {t("Remove the program")}
              </Button>
            ) : (
              <Button onClick={close}>{t("Close")}</Button>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
