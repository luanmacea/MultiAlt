import { useTr } from "../../i18n/text";

/**
 * A opção "Random" de todo intervalo que o usuário define (AFK, Auto Rejoin,
 * espera entre contas, atraso das gravações). O campo de cima continua sendo o
 * **mínimo**; ligada a opção, aparece o do **máximo** (os `children`) e o app
 * sorteia um tempo novo entre os dois a cada vez. Desligada, vale o tempo fixo
 * de sempre. Ver docs/features/random-timing.md.
 */
export function RandomRange({
  enabled,
  onToggle,
  disabled = false,
  ariaLabel,
  topLabel,
  children,
}: {
  enabled: boolean;
  onToggle: (on: boolean) => void;
  disabled?: boolean;
  /** Nome do tempo que ganha a faixa ("Rejoin every"): vai no nome do interruptor. */
  ariaLabel: string;
  /** Rótulo da linha dos campos (padrão "Up to"). */
  topLabel?: string;
  /** Os campos do máximo, mostrados só com a opção ligada. */
  children: React.ReactNode;
}) {
  const t = useTr();
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <span className="w-36 shrink-0 text-[12px] theme-muted">{t("Random")}</span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`${t("Random")}: ${ariaLabel}`}
          disabled={disabled}
          onClick={() => onToggle(!enabled)}
          className="rounded-full p-0.5 focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] disabled:opacity-60"
        >
          <span aria-hidden="true" data-on={enabled} className="ui-switch block" />
        </button>
        <span className="text-[11px] leading-4 theme-muted">
          {enabled ? t("A new time between the two, every time.") : t("Off: always the same time.")}
        </span>
      </div>
      {enabled ? (
        <div className="flex items-center gap-2">
          <span className="w-36 shrink-0 text-[12px] theme-muted">{topLabel ?? t("Up to")}</span>
          {children}
        </div>
      ) : null}
    </div>
  );
}
