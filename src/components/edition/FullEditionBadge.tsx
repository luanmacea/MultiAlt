import { useTr } from "../../i18n/text";

/**
 * Selo das funções que vêm na versão completa (Nexus e Web Server), que é grátis. Cor e texto diferentes do selo
 * PRO de propósito: ninguém deve achar que precisa pagar (dono, 03/12/2026).
 */
export function FullEditionBadge({ className = "" }: { className?: string }) {
  const t = useTr();
  return (
    <span
      data-testid="full-edition-badge"
      aria-label={t("Free in the full version")}
      title={t("Free in the full version")}
      className={`inline-flex items-center rounded px-1 py-px text-[11px] font-bold leading-none tracking-wider border text-sky-400 border-sky-400/50 bg-sky-500/10 ${className}`}
    >
      FULL
    </span>
  );
}
