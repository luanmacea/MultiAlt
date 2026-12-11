import { useState, useRef, useMemo, useEffect } from "react";
import {
  Check,
  CheckCheck,
  CircleSlash,
  KeyRound,
  Loader2,
  Clock,
  CircleAlert,
  type LucideIcon,
} from "lucide-react";
import { useConfirm } from "../../hooks/usePrompt";
import { useAccountLabel } from "../../hooks/useAccountLabel";
import { useModalClose, type ModalCloseState } from "../../hooks/useModalClose";
import { Dialog } from "../ui/Dialog";
import { useStore } from "../../store";
import { Button } from "../ui/Button";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import {
  ACTION_OUTCOME_ORDER,
  countOutcomes,
  rowsFromFollow,
  rowsFromFriendLink,
  sortRows,
  type ActionKind,
  type ActionOutcome,
} from "../../utils/actionReport";

const ICONS: Record<ActionOutcome, LucideIcon> = {
  login: KeyRound,
  failed: CircleAlert,
  running: Loader2,
  pending: Clock,
  skipped: CircleSlash,
  already: CheckCheck,
  ok: Check,
};

/** Cor de cada resultado. A pista que não depende dela é o ícone + o texto. */
const TONES: Record<ActionOutcome, string> = {
  login: "text-amber-300 bg-amber-500/15 border-amber-500/30",
  failed: "text-red-300 bg-red-500/15 border-red-500/30",
  running: "text-sky-300 bg-sky-500/15 border-sky-500/30",
  pending: "text-zinc-300 bg-zinc-500/15 border-zinc-500/30",
  skipped: "text-zinc-300 bg-zinc-500/15 border-zinc-500/30",
  already: "text-emerald-300 bg-emerald-500/10 border-emerald-500/25",
  ok: "text-emerald-300 bg-emerald-500/15 border-emerald-500/30",
};

/**
 * Resultado conta a conta das ações do menu "Actions" e do clique direito —
 * o mesmo desenho do "Check accounts": números que filtram, uma linha por
 * conta com o motivo, e o que dá para fazer com o que falhou. Sessão morta
 * vira "precisa de login" e oferece "Fazer login de novo". Ver
 * docs/features/accounts.md.
 */
export function ActionResultsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { closing, visible, handleClose }: ModalCloseState = useModalClose(open, onClose);
  const confirm = useConfirm();
  const t = useTr();
  const accountLabel = useAccountLabel();
  const store = useStore();

  // O store zera o relatório ao fechar; a animação de saída ainda precisa dele.
  const lastReport = useRef(store.actionReport);
  if (store.actionReport) lastReport.current = store.actionReport;
  const report = store.actionReport ?? lastReport.current;

  const [filter, setFilter] = useState<ActionOutcome | null>(null);
  useEffect(() => {
    if (!open) setFilter(null);
  }, [open]);

  const loginDetail = t("Roblox ended this session. Sign in again to use the account.");
  // Make Friends e Follow: as linhas vêm ao vivo do backend enquanto rodam.
  // O Make Friends é grátis desde 03/12/2026; o Follow é PRO (`batch_actions`)
  // e na build grátis não existe.
  const liveRows = useMemo(() => {
    if (!report?.running) return null;
    if (report.kind === "make-friends" && store.friendLinkState?.accounts.length) {
      return rowsFromFriendLink(store.friendLinkState, loginDetail);
    }
    if (IS_PRO_BUILD && report.kind === "follow" && store.followUserState?.accounts.length) {
      return rowsFromFollow(store.followUserState, loginDetail, t("Waiting for you in the browser window"));
    }
    return null;
  }, [report, store.friendLinkState, store.followUserState, loginDetail, t]);

  const allRows = useMemo(() => sortRows(liveRows ?? report?.rows ?? []), [liveRows, report]);
  const counts = useMemo(() => countOutcomes(allRows), [allRows]);
  const accountsById = useMemo(() => new Map(store.accounts.map((a) => [a.UserID, a])), [store.accounts]);

  if (!visible || !report) return null;

  const rows = filter ? allRows.filter((r) => r.outcome === filter) : allRows;
  const loginIds = allRows.filter((r) => r.outcome === "login").map((r) => r.userId);
  const failedIds = allRows.filter((r) => r.outcome === "failed" || r.outcome === "login").map((r) => r.userId);
  const done = allRows.filter((r) => r.outcome !== "pending" && r.outcome !== "running").length;

  const outcomeLabel = (outcome: ActionOutcome): string => okLabel(report.kind, outcome, t);

  async function signInAgain() {
    if (loginIds.length === 0 || report?.running) return;
    const ok = await confirm(
      t(
        "{{count}} account(s) need to sign in again. A browser window opens for each one, one at a time, with the username and password filled in when they are saved. You solve the CAPTCHA, and the new session goes into the same account.",
        { count: loginIds.length }
      )
    );
    if (!ok) return;
    await store.reloginAccounts(loginIds);
  }

  function selectFailed() {
    store.setSelectedIds(new Set(failedIds));
    handleClose();
  }

  const footerNote = report.running ? (
    <span className="text-[12px] theme-muted min-h-[1em] flex items-center gap-1.5">
      <Loader2 size={12} className="animate-spin" aria-hidden="true" />
      {allRows.length > 0 ? t("Working {{done}}/{{total}}...", { done, total: allRows.length }) : t("Working...")}
    </span>
  ) : null;

  const footerActions = (
    <>
      {store.reloginRunning && (
        <Button size="sm" variant="ghost" onClick={() => store.cancelRelogin()}>
          {t("Cancel sign-ins")}
        </Button>
      )}
      {!report.running && loginIds.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => void signInAgain()}>
          {t("Sign in again ({{count}})", { count: loginIds.length })}
        </Button>
      )}
      {!report.running && failedIds.length > 0 && (
        <Button size="sm" variant="ghost" onClick={selectFailed}>
          {t("Select the ones that failed")}
        </Button>
      )}
      <Button size="sm" variant="tinted" onClick={handleClose}>
        {t("Close")}
      </Button>
    </>
  );

  return (
    <Dialog
      title={report.title}
      size="lg"
      maxHeight={640}
      closing={closing}
      onClose={handleClose}
      testId="action-results-dialog"
      footerStart={footerNote}
      footer={footerActions}
    >
      {allRows.length > 0 && (
        <div role="group" aria-label={t("Filter by result")} className="flex flex-wrap gap-1.5 pb-3">
          <FilterChip active={filter === null} onClick={() => setFilter(null)} label={t("All")} count={allRows.length} />
          {ACTION_OUTCOME_ORDER.filter((o) => counts[o] > 0).map((o) => (
            <FilterChip
              key={o}
              active={filter === o}
              onClick={() => setFilter(filter === o ? null : o)}
              label={outcomeLabel(o)}
              count={counts[o]}
              Icon={ICONS[o]}
              tone={TONES[o]}
            />
          ))}
        </div>
      )}

      {report.summary && (
        <p data-testid="action-results-summary" className="pb-3 text-[12px] theme-muted">
          {report.summary}
        </p>
      )}

      {allRows.length > 0 && (
        <ul className="rounded-xl border theme-border divide-y theme-border">
          {rows.map((row) => {
            const Icon = ICONS[row.outcome];
            return (
              <li
                key={row.userId}
                data-testid={`action-row-${row.userId}`}
                className="flex items-start gap-3 px-3 py-2 text-[12px]"
              >
                <div className="flex-1 min-w-0">
                  <div className="text-zinc-200 truncate">{accountLabel(accountsById.get(row.userId), row.userId)}</div>
                  {row.detail && <div className="text-[11px] theme-muted whitespace-normal break-words">{row.detail}</div>}
                </div>
                <span
                  className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONES[row.outcome]}`}
                >
                  <Icon
                    size={11}
                    strokeWidth={2.5}
                    aria-hidden="true"
                    className={row.outcome === "running" ? "animate-spin" : undefined}
                  />
                  {outcomeLabel(row.outcome)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

/** O texto de cada resultado; "OK" e "já estava" dizem o que a ação fez. */
function okLabel(kind: ActionKind, outcome: ActionOutcome, t: ReturnType<typeof useTr>): string {
  switch (outcome) {
    case "login":
      return t("Needs sign-in");
    case "failed":
      return t("Failed");
    case "running":
      return t("Working");
    case "pending":
      return t("Waiting");
    case "skipped":
      // "Check emails": e-mail sem verificar ou sem e-mail (o detalhe diz qual).
      return kind === "check-emails" ? t("Not verified") : t("Skipped");
    case "already":
      return kind === "follow" ? t("Already following") : t("Already done");
    default:
      switch (kind) {
        case "refresh-cookies":
          return t("Refreshed");
        case "copy-cookies":
          return t("Copied");
        case "make-friends":
          return t("Linked");
        case "follow":
          return t("Followed");
        case "move-group":
          return t("Moved");
        case "restart-clients":
          return t("Restarting");
        case "add-auto-rejoin":
          return t("Added");
        case "close-all":
          return t("Closed");
        case "remove-accounts":
          return t("Removed");
        case "relogin":
          return t("Signed in");
        case "recheck-invalid":
          return t("Session works");
        case "check-emails":
          return t("Verified");
        default:
          return t("OK");
      }
  }
}

function FilterChip({
  active,
  onClick,
  label,
  count,
  Icon,
  tone,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
  Icon?: LucideIcon;
  tone?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${tone ?? "theme-border text-zinc-300"} ${active ? "ring-1 ring-[var(--accent-color)]" : "opacity-80 hover:opacity-100"}`}
    >
      {Icon && <Icon size={11} strokeWidth={2.5} aria-hidden="true" />}
      {label}
      <span className="tabular-nums">{count}</span>
    </button>
  );
}
