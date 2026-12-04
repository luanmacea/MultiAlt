import { useCallback, useEffect, useRef, useState } from "react";
import { useTr } from "../../i18n/text";
import { invoke } from "@tauri-apps/api/core";
import { Check, ClipboardCopy, FileArchive, FolderOpen, LifeBuoy, MessageCircle } from "lucide-react";
import { useStore } from "../../store";
import { loadGameIdentity } from "../../hooks/useGameIdentity";
import { Button } from "../ui/Button";
import { useModalClose, type ModalCloseState } from "../../hooks/useModalClose";
import { Dialog } from "../ui/Dialog";
import {
  reportProblemFileText,
  type ProblemReportData,
  type ReportProblemOptions,
} from "../../utils/reportProblem";

/** O nome do jogo não pode segurar o relatório (sem internet, por exemplo). */
const GAME_NAME_WAIT_MS = 2_500;

type Phase =
  | { kind: "working" }
  | { kind: "ready"; text: string; path: string | null; saveError: string | null; copied: boolean }
  | { kind: "error"; message: string };

function fileNameOf(path: string | null): string | null {
  if (!path) return null;
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || null;
}

type LogsState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; path: string; files: number; redacted: boolean }
  | { kind: "error"; message: string };

/**
 * Os logs do Roblox num arquivo só (dono, 29/11/2026): o relatório acima só
 * traz as quedas que o app **viu**; quando a queda passou despercebida, o que
 * resolve é o log inteiro do cliente. O backend junta os das últimas 24 h num
 * `.zip` em `<pasta de dados>/logs` (`export_roblox_logs`), limpos quando a
 * caixa está marcada (o padrão). Nada sai do PC sozinho.
 */
function RobloxLogsExport() {
  const t = useTr();
  const [redact, setRedact] = useState(true);
  const [state, setState] = useState<LogsState>({ kind: "idle" });

  const save = async () => {
    setState({ kind: "saving" });
    try {
      const saved = await invoke<{ path: string; files: number }>("export_roblox_logs", { redact });
      setState({ kind: "saved", path: saved.path, files: saved.files, redacted: redact });
    } catch (e) {
      setState({ kind: "error", message: String(e) });
    }
  };

  return (
    <section
      className="rounded-lg border border-[var(--border-color)] px-3 py-2.5 space-y-2"
      aria-label={t("Roblox logs")}
      data-testid="roblox-logs-export"
    >
      <p className="text-[13px] font-medium text-[var(--panel-fg)]">{t("Roblox logs")}</p>
      <p className="text-[12px] leading-relaxed theme-muted">{t("Saves the Roblox logs of the last 24 hours in one file to attach in the MultiAlt Discord. They show what Roblox wrote when an account dropped or did not come back.")}</p>
      <label className="flex items-center gap-2 text-[12.5px] text-[var(--panel-fg)]">
        <input
          type="checkbox"
          checked={redact}
          onChange={(event) => setRedact(event.target.checked)}
          data-testid="roblox-logs-redact"
        />
        {t("Remove account names, user IDs and login tickets")}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="tinted"
          disabled={state.kind === "saving"}
          data-testid="roblox-logs-save"
          onClick={() => void save()}
        >
          <FileArchive size={14} strokeWidth={1.8} aria-hidden="true" />
          {state.kind === "saving" ? t("Saving...") : t("Save Roblox logs")}
        </Button>
        {state.kind === "saved" && (
          <Button
            size="sm"
            variant="ghost"
            data-testid="roblox-logs-open-folder"
            onClick={() => void invoke("open_problem_report_folder", { path: state.path }).catch(() => {})}
          >
            <FolderOpen size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Open folder")}
          </Button>
        )}
      </div>
      {state.kind === "saved" && (
        <p className="text-[12px] text-[var(--panel-fg)]" role="status" data-testid="roblox-logs-saved">
          {t("Saved {{n}} logs to {{file}}. Attach that file in the MultiAlt Discord.", { n: state.files, file: fileNameOf(state.path) ?? state.path })}
        </p>
      )}
      {state.kind === "saved" && !state.redacted && (
        <p className="text-[12px] text-amber-400" data-testid="roblox-logs-raw-warning">
          {t("Not cleaned: the file has your account names, user IDs and login tickets. Only send it to someone you trust.")}
        </p>
      )}
      {state.kind === "error" && (
        <p className="text-[12px] text-red-400" role="alert" data-testid="roblox-logs-error">
          {t("Could not save the Roblox logs: {{error}}", { error: state.message })}
        </p>
      )}
    </section>
  );
}

async function gameNames(data: ProblemReportData): Promise<Map<number, string | null>> {
  const names = new Map<number, string | null>();
  const ids = [...new Set(data.drops.map((d) => d.placeId).filter((id): id is number => id !== null))];
  const lookups = Promise.all(
    ids.map((id) =>
      loadGameIdentity(id)
        .then((identity) => names.set(id, identity.name ?? null))
        .catch(() => names.set(id, null))
    )
  );
  await Promise.race([lookups, new Promise((resolve) => window.setTimeout(resolve, GAME_NAME_WAIT_MS))]);
  return names;
}

/**
 * "Report a problem" (pedido do dono, 15/11/2026): um clique monta o relatório
 * das quedas das últimas 24 h e grava **um arquivo só** (`.txt`, resumo em cima
 * e completo embaixo) em `<pasta de dados>/problem-reports`. A tela mostra a
 * prévia desse mesmo texto e diz uma coisa só: mande este arquivo no Discord
 * (dono, 02/12/2026: copiar um texto E anexar um arquivo confundia). Copiar só
 * aparece como plano B, quando gravar falha. **As duas builds** (suporte não é
 * função paga): na grátis o relatório diz que a reconexão automática é PRO.
 * Nada sai do PC sozinho — a pessoa manda o arquivo.
 */
export function ReportProblemDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useStore();
  const { closing, visible, handleClose }: ModalCloseState = useModalClose(open, onClose);
  const t = useTr();
  const [phase, setPhase] = useState<Phase>({ kind: "working" });
  const runId = useRef(0);
  const accounts = store.accounts;

  const build = useCallback(async () => {
    const id = ++runId.current;
    setPhase({ kind: "working" });
    try {
      const data = await invoke<ProblemReportData>("get_problem_report");
      const names = await gameNames(data);
      const options: ReportProblemOptions = {
        gameName: (placeId) => names.get(placeId) ?? null,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        anonymizeContext: {
          accountNames: accounts.flatMap((a) => [a.Username, a.Alias]).filter((n): n is string => !!n),
          userIds: accounts.map((a) => a.UserID),
        },
      };
      // O texto da prévia é o do arquivo, o mesmo valor: o que a pessoa vê é o que vai.
      const text = reportProblemFileText(data, options);
      let path: string | null = null;
      let saveError: string | null = null;
      try {
        path = await invoke<string>("save_problem_report", { text });
      } catch (e) {
        saveError = String(e);
      }
      if (runId.current === id) setPhase({ kind: "ready", text, path, saveError, copied: false });
    } catch (e) {
      if (runId.current === id) setPhase({ kind: "error", message: String(e) });
    }
  }, [accounts]);

  useEffect(() => {
    // Monta de novo só ao abrir: a lista de contas mudando não refaz o relatório.
    if (open) void build();
  }, [open]);

  if (!visible) return null;

  // Plano B, só quando o arquivo não pôde ser gravado: copiar o mesmo texto.
  const copyText = async () => {
    if (phase.kind !== "ready") return;
    try {
      await navigator.clipboard.writeText(phase.text);
      setPhase({ ...phase, copied: true });
    } catch {
      setPhase({ ...phase, copied: false });
    }
  };

  const fileName = phase.kind === "ready" ? fileNameOf(phase.path) : null;

  return (
    <Dialog
      title={t("Report a problem")}
      icon={<LifeBuoy size={17} strokeWidth={1.9} />}
      size="lg"
      maxHeight={640}
      closing={closing}
      onClose={handleClose}
      testId="report-problem-dialog"
      trapFocus
      footerStart={
        phase.kind === "ready" && phase.path ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid="report-problem-open-folder"
            onClick={() => void invoke("open_problem_report_folder", { path: phase.path }).catch(() => {})}
          >
            <FolderOpen size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Open folder")}
          </Button>
        ) : undefined
      }
      footer={
        <>
          {phase.kind === "ready" && !phase.path && (
            <Button size="sm" variant="ghost" data-testid="report-problem-copy" onClick={() => void copyText()}>
              {phase.copied ? (
                <Check size={14} strokeWidth={2} aria-hidden="true" />
              ) : (
                <ClipboardCopy size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              {phase.copied ? t("Copied") : t("Copy text")}
            </Button>
          )}
          <Button
            size="sm"
            variant="tinted"
            data-testid="report-problem-open-discord"
            onClick={() => void invoke("open_discord_invite").catch(() => {})}
          >
            <MessageCircle size={14} strokeWidth={1.8} aria-hidden="true" />
            {t("Open Discord")}
          </Button>
          <Button size="sm" onClick={handleClose}>
            {t("Close")}
          </Button>
        </>
      }
    >
      <div className="px-4 py-3 space-y-3" data-testid="report-problem-body">
        {phase.kind === "working" && (
          <p className="text-[12.5px] theme-muted" role="status">
            {t("Building the report...")}
          </p>
        )}
        {phase.kind === "error" && (
          <p className="text-[12.5px] text-red-400" role="alert">
            {t("Could not build the report: {{error}}", { error: phase.message })}
          </p>
        )}
        {phase.kind === "ready" && (
          <>
            {fileName ? (
              <div className="space-y-1" role="status" data-testid="report-problem-status">
                <p className="text-[13px] font-medium text-[var(--panel-fg)]">
                  {t("Send this file in the MultiAlt Discord.")}
                </p>
                <p className="text-[12px] theme-muted break-all" data-testid="report-problem-file">
                  {t("File: {{file}}", { file: fileName })}
                </p>
              </div>
            ) : (
              <div className="space-y-1" role="alert">
                <p className="text-[12.5px] text-amber-400" data-testid="report-problem-save-error">
                  {t("Could not save the file: {{error}}", { error: phase.saveError ?? "" })}
                </p>
                <p className="text-[12px] theme-muted">
                  {t("Copy the text below and paste it in the MultiAlt Discord instead.")}
                </p>
              </div>
            )}
            <textarea
              readOnly
              spellCheck={false}
              aria-label={t("Report preview")}
              value={phase.text}
              data-testid="report-problem-preview"
              className="theme-input w-full h-64 rounded-lg p-2.5 font-mono text-[11px] leading-relaxed resize-none overflow-auto"
            />
            <p className="text-[11.5px] leading-relaxed theme-muted">
              {fileName
                ? t(
                    "This is exactly what the file has. Accounts appear as Account 1, 2... Names, user IDs, cookies, passwords, IP addresses and your Windows user name are removed. Nothing is sent by MultiAlt: you send the file yourself."
                  )
                : t(
                    "Accounts appear as Account 1, 2... Names, user IDs, cookies, passwords, IP addresses and your Windows user name are removed. Nothing is sent by MultiAlt: you paste it yourself."
                  )}
            </p>
          </>
        )}
        <RobloxLogsExport />
      </div>
    </Dialog>
  );
}

/**
 * O botão que abre o relatório. Mesmo nas duas builds, sem selo nem trava:
 * suporte não é PRO.
 */
export function ReportProblemButton({ size = "sm" }: { size?: "sm" | "md" }) {
  const [open, setOpen] = useState(false);
  const t = useTr();
  return (
    <>
      <Button
        size={size}
        variant="ghost"
        data-testid="report-problem-button"
        title={t("Account dropped and did not come back? Builds a report of the recent drops to send to the developer")}
        onClick={() => setOpen(true)}
      >
        <LifeBuoy size={14} strokeWidth={1.8} aria-hidden="true" />
        {t("Report a problem")}
      </Button>
      <ReportProblemDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
