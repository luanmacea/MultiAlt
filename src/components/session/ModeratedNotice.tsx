import { useState } from "react";
import { Check, ClipboardCopy, ExternalLink, ShieldAlert, X } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "../ui/Button";
import { moderatedErrorDetail, moderatedHintText, moderatedNoticeText } from "../../utils/robloxErrors";

export interface ModeratedNoticeAccount {
  userId: number;
  name: string;
  /** O erro como o launch o devolveu (com o texto do Roblox). */
  error: string;
}

/**
 * Aviso único das contas que o Roblox recusou por estarem banidas ou
 * restritas (403 "User is moderated"). Substitui uma linha vermelha com o JSON
 * por tentativa: uma frase simples, o botão que abre a conta no navegador em
 * roblox.com/not-approved (onde o Roblox mostra o motivo e o recurso) e os
 * "Detalhes" com o texto original. Banida é uma parada legítima: ninguém
 * tenta de novo sozinho.
 */
export function ModeratedNotice({
  accounts,
  onOpenBrowser,
  onDismiss,
}: {
  accounts: ModeratedNoticeAccount[];
  onOpenBrowser: (userId: number) => void;
  /** Só com o lote terminado: antes disso o aviso acompanha a fila. */
  onDismiss?: () => void;
}) {
  const t = useTr();
  const [showDetails, setShowDetails] = useState(false);
  const [copied, setCopied] = useState(false);
  if (accounts.length === 0) return null;

  const names = accounts.map((a) => a.name);
  const many = accounts.length > 1;
  // Sem nomes de conta: é o que se cola num ticket de suporte.
  const supportText = [...new Set(accounts.map((a) => moderatedErrorDetail(a.error)))].join("\n");

  const copyForSupport = async () => {
    try {
      await navigator.clipboard.writeText(supportText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div data-testid="session-moderated-notice" role="status" className="flex flex-col gap-1.5 px-3 py-2.5 text-[12px]">
      <div className="flex items-start gap-2">
        <ShieldAlert size={14} strokeWidth={1.75} aria-hidden="true" className="mt-[1px] shrink-0 text-red-400" />
        <div className="min-w-0 flex flex-col gap-0.5">
          <p className="text-[var(--panel-fg)] break-words">{moderatedNoticeText(names, t)}</p>
          <p className="theme-muted">{moderatedHintText(accounts.length, t)}</p>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t("Dismiss")}
            title={t("Dismiss")}
            className="ms-auto inline-flex w-6 h-6 shrink-0 items-center justify-center rounded-md theme-muted hover:text-red-400 hover:bg-[var(--row-hover)] transition-colors"
          >
            <X size={13} strokeWidth={2} />
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 ps-[22px]">
        {accounts.map((account) => (
          <Button
            key={account.userId}
            size="sm"
            variant="tinted"
            data-testid={`moderated-open-${account.userId}`}
            onClick={() => onOpenBrowser(account.userId)}
            aria-label={many ? t("Open {{name}} in browser", { name: account.name }) : undefined}
            title={t("Opens this account signed in, on the page where Roblox shows the reason and the appeal.")}
          >
            <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
            {many ? t("Open {{name}} in browser", { name: account.name }) : t("Open in browser")}
          </Button>
        ))}
        <Button
          size="sm"
          variant="ghost"
          data-testid="moderated-details-toggle"
          aria-expanded={showDetails}
          onClick={() => setShowDetails((open) => !open)}
        >
          {t("Details")}
        </Button>
      </div>
      {showDetails && (
        <div className="ps-[22px] flex flex-col gap-1.5">
          <pre
            data-testid="moderated-details"
            className="m-0 whitespace-pre-wrap break-words rounded-md border theme-border bg-[var(--panel-soft)] p-2 font-mono text-[11px] theme-muted"
          >
            {supportText}
          </pre>
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            data-testid="moderated-copy-support"
            onClick={() => void copyForSupport()}
            title={t("Copies Roblox's answer without account names, ids or cookies, to paste in a support ticket")}
          >
            {copied ? (
              <Check size={13} strokeWidth={2} aria-hidden="true" />
            ) : (
              <ClipboardCopy size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
            {copied ? t("Copied") : t("Copy for support")}
          </Button>
        </div>
      )}
    </div>
  );
}
