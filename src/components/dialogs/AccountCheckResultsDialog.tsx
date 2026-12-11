import { useState, useRef, useMemo, useEffect } from "react";
import { X, Ban, TriangleAlert, Check, CircleHelp, Loader2, type LucideIcon } from "lucide-react";
import { useStore } from "../../store";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { useAccountLabel } from "../../hooks/useAccountLabel";
import { useModalClose, type ModalCloseState } from "../../hooks/useModalClose";
import { useConfirm } from "../../hooks/usePrompt";
import { useTr } from "../../i18n/text";
import {
  buildCheckReport,
  mergeCheckResults,
  type AccountCheckOutcome,
} from "../../utils/accountCheck";
import { moderationLabel } from "../../utils/moderation";
import { buildFixPlan, runFixPlan } from "../../utils/fixAll";

const ICONS: Record<AccountCheckOutcome, LucideIcon> = {
  banned: Ban,
  warned: TriangleAlert,
  invalid: X,
  unknown: CircleHelp,
  ok: Check,
};

/** Cor de cada resultado. A pista que não depende dela é o ícone + o texto. */
const TONES: Record<AccountCheckOutcome, string> = {
  banned: "text-rose-300 bg-rose-500/15 border-rose-500/30",
  warned: "text-amber-300 bg-amber-500/15 border-amber-500/30",
  invalid: "text-red-300 bg-red-500/15 border-red-500/30",
  unknown: "text-zinc-300 bg-zinc-500/15 border-zinc-500/30",
  ok: "text-emerald-300 bg-emerald-500/15 border-emerald-500/30",
};

/** Ordem dos filtros: a mesma da lista (o que pede ação primeiro). */
const OUTCOMES: AccountCheckOutcome[] = ["banned", "warned", "invalid", "unknown", "ok"];

/**
 * Resultado do "Check accounts" em lote: QUAIS contas estão banidas, advertidas,
 * com a sessão inválida ou não deram para conferir (o toast de contagens só
 * dizia quantas). Os números do topo filtram a lista. "Select banned" deixa só
 * as banidas selecionadas; "Retry" confere de novo as que não deram para conferir
 * e junta a resposta ao resultado, sem perder o que já se sabia. Ver
 * docs/features/accounts.md.
 */
export function AccountCheckResultsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTr();
  const store = useStore();
  const accountLabel = useAccountLabel();
  const confirm = useConfirm();
  const { closing, visible, handleClose }: ModalCloseState = useModalClose(open, onClose);

  // O store zera o relatório ao fechar; a animação de saída ainda precisa dele.
  const lastReport = useRef(store.accountCheckReport);
  if (store.accountCheckReport) lastReport.current = store.accountCheckReport;
  const report = store.accountCheckReport ?? lastReport.current;

  const [filter, setFilter] = useState<AccountCheckOutcome | null>(null);
  useEffect(() => {
    if (!open) setFilter(null);
  }, [open]);

  const built = useMemo(
    () => buildCheckReport(report?.results ?? [], store.moderationByUserId),
    [report, store.moderationByUserId]
  );
  const accountsById = useMemo(() => new Map(store.accounts.map((a) => [a.UserID, a])), [store.accounts]);

  if (!visible || !report) return null;

  const rows = filter ? built.rows.filter((r) => r.outcome === filter) : built.rows;
  const bannedIds = built.rows.filter((r) => r.outcome === "banned").map((r) => r.userId);
  const unknownIds = built.rows.filter((r) => r.outcome === "unknown").map((r) => r.userId);
  const invalidIds = built.rows.filter((r) => r.outcome === "invalid").map((r) => r.userId);
  const checking = store.accountCheckProgress !== null;
  const fixPlan = buildFixPlan(built.rows, store.moderationByUserId);

  const outcomeLabel = (outcome: AccountCheckOutcome): string => {
    switch (outcome) {
      case "banned":
        return t("Banned");
      case "warned":
        return t("Warned");
      case "invalid":
        return t("Invalid session");
      case "unknown":
        return t("Couldn't check");
      default:
        return t("OK");
    }
  };

  function selectBanned() {
    store.setSelectedIds(new Set(bannedIds));
    handleClose();
  }

  /** Sessão morta não se conserta com refresh: o caminho é logar de novo. */
  async function signInAgain() {
    if (invalidIds.length === 0 || checking) return;
    const ok = await confirm(
      t(
        "{{count}} account(s) need to sign in again. A browser window opens for each one, one at a time, with the username and password filled in when they are saved. You solve the CAPTCHA, and the new session goes into the same account.",
        { count: invalidIds.length }
      )
    );
    if (!ok) return;
    handleClose();
    await store.reloginAccounts(invalidIds);
  }

  /**
   * "Fix all" (lote RAM+, onda 6): um por vez, sempre com a pessoa. Os novos
   * logins vão pelo "Sign in again" de sempre (o backend confere de quem é a
   * sessão e só troca a senha por `replace_password`); trava e ban vencido
   * abrem o navegador da conta, perguntando antes de cada uma (utils/fixAll.ts).
   */
  async function fixAll() {
    if (fixPlan.length === 0 || checking) return;
    const signIn = fixPlan.filter((s) => s.action === "signIn").length;
    const browser = fixPlan.length - signIn;
    const ok = await confirm(
      t(
        "Fix {{count}} account(s), one at a time, with you at the screen: {{signIn}} sign in again in a browser window (you solve the CAPTCHA), {{browser}} open in the browser so you can finish on roblox.com.",
        { count: fixPlan.length, signIn, browser }
      )
    );
    if (!ok) return;
    handleClose();
    await runFixPlan(fixPlan, {
      relogin: (ids) => store.reloginAccounts(ids),
      openBrowser: (id) => store.openAccountBrowser(id),
      confirmNext: (id) =>
        confirm(
          t("Open {{name}} in the browser? Finish on roblox.com, then come back for the next one.", {
            name: accountLabel(accountsById.get(id), id),
          })
        ),
    });
  }

  async function retryUnchecked() {
    if (!report || unknownIds.length === 0 || checking) return;
    const summary = await store.checkAccounts(unknownIds);
    if (summary) {
      store.setAccountCheckReport({ results: mergeCheckResults(report.results, summary.results), at: Date.now() });
    }
  }

  const progressNote =
    checking && store.accountCheckProgress ? (
      <span className="text-[12px] theme-muted min-h-[1em] flex items-center gap-1.5">
        <Loader2 size={12} className="animate-spin" aria-hidden="true" />
        {t("Checking {{done}}/{{total}}...", store.accountCheckProgress)}
      </span>
    ) : null;

  const footerActions = (
    <>
      {unknownIds.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => void retryUnchecked()} disabled={checking}>
          {t("Retry {{count}} that couldn't be checked", { count: unknownIds.length })}
        </Button>
      )}
      {fixPlan.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => void fixAll()} disabled={checking}>
          {t("Fix all ({{count}})", { count: fixPlan.length })}
        </Button>
      )}
      {invalidIds.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => void signInAgain()} disabled={checking}>
          {t("Sign in again ({{count}})", { count: invalidIds.length })}
        </Button>
      )}
      {bannedIds.length > 0 && (
        <Button size="sm" variant="ghost" onClick={selectBanned}>
          {t("Select banned")}
        </Button>
      )}
      <Button size="sm" variant="tinted" onClick={handleClose}>
        {t("Close")}
      </Button>
    </>
  );

  return (
    <Dialog
      title={t("Account check results")}
      size="lg"
      maxHeight={640}
      closing={closing}
      onClose={handleClose}
      testId="account-check-results-dialog"
      footerStart={progressNote}
      footer={footerActions}
    >
      <div role="group" aria-label={t("Filter by result")} className="flex flex-wrap gap-1.5 pb-3">
        <FilterChip
          active={filter === null}
          onClick={() => setFilter(null)}
          label={t("All")}
          count={built.rows.length}
        />
        {OUTCOMES.filter((o) => built.counts[o] > 0).map((o) => (
          <FilterChip
            key={o}
            active={filter === o}
            onClick={() => setFilter(filter === o ? null : o)}
            label={outcomeLabel(o)}
            count={built.counts[o]}
            Icon={ICONS[o]}
            tone={TONES[o]}
          />
        ))}
      </div>

      <ul className="rounded-xl border theme-border divide-y theme-border">
        {rows.map((row) => {
          const Icon = ICONS[row.outcome];
          // "Warned" / "Banned" já está na pílula: a linha de detalhe só entra quando acrescenta algo.
          const label = row.moderation ? moderationLabel(row.moderation, t) : "";
          const detail = label === outcomeLabel(row.outcome) ? "" : label;
          const note = row.moderation?.note ? t("Moderator note: {{note}}", { note: row.moderation.note }) : "";
          return (
            <li
              key={row.userId}
              data-testid={`check-row-${row.userId}`}
              className="flex items-start gap-3 px-3 py-2 text-[12px]"
            >
              <div className="flex-1 min-w-0">
                <div className="text-zinc-200 truncate">{accountLabel(accountsById.get(row.userId), row.userId)}</div>
                {detail && <div className="text-[11px] theme-muted">{detail}</div>}
                {note && <div className="text-[11px] theme-muted whitespace-normal break-words">{note}</div>}
              </div>
              <span
                className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONES[row.outcome]}`}
              >
                <Icon size={11} strokeWidth={2.5} aria-hidden="true" />
                {outcomeLabel(row.outcome)}
              </span>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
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
