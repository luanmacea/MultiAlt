import { useId, type ReactNode } from "react";
import { ChevronRight, Info } from "lucide-react";
import { Tooltip } from "../ui/Tooltip";
import { useTr } from "../../i18n/text";

/**
 * A casca das três abas do Modo AFK (direção B, aprovada pelo dono em
 * 21/11/2026): no centro, o que se acompanha por horas (a barra de comando e
 * as contas); à direita, um painel fixo com os ajustes, que rola sozinho.
 *
 * A barra fica fora da rolagem do centro: ligar e parar estão sempre à vista.
 * Em contêiner estreito (modal pequeno) as duas colunas viram uma, e a casca
 * inteira rola.
 */
export function AfkShell({
  bar,
  children,
  panel,
  panelLabel,
  panelTour,
  scrollTestId,
  scrollRef,
}: {
  bar: ReactNode;
  children: ReactNode;
  panel?: ReactNode;
  /** Nome do painel para leitor de tela ("Settings"). */
  panelLabel?: string;
  panelTour?: string;
  scrollTestId?: string;
  scrollRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div className="afk-shell" data-has-panel={panel ? "true" : "false"}>
      <div className="afk-center">
        <div className="afk-center-bar">{bar}</div>
        <div ref={scrollRef} data-testid={scrollTestId} className="afk-center-scroll overflow-y-auto">
          {children}
        </div>
      </div>
      {panel ? (
        <aside className="afk-panel" aria-label={panelLabel} data-tour={panelTour}>
          {panel}
        </aside>
      ) : null}
    </div>
  );
}

/** O título do painel ("Settings"). */
export function PanelTitle({ children }: { children: ReactNode }) {
  return <h2 className="afk-panel-title">{children}</h2>;
}

/** Uma seção do painel: o rótulo em caixa alta é o próprio título dela. */
export function PanelSection({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <section className="afk-panel-section" aria-labelledby={id} data-testid={testId}>
      <h3 id={id} className="afk-section-label">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Linha do painel: rótulo à esquerda, controle à direita, dica embaixo. */
export function PanelRow({
  label,
  labelFor,
  info,
  hint,
  control,
  stacked = false,
}: {
  label: ReactNode;
  labelFor?: string;
  /** Ajuda longa atrás de um (i), em vez de texto sempre aberto. */
  info?: string;
  hint?: ReactNode;
  control?: ReactNode;
  /** O controle embaixo do rótulo, na largura toda (campo de tecla, grupo). */
  stacked?: boolean;
}) {
  const labelNode = labelFor ? (
    <label htmlFor={labelFor} className="afk-row-label">
      {label}
    </label>
  ) : (
    <span className="afk-row-label">{label}</span>
  );
  return (
    <div className="afk-row" data-stacked={stacked ? "true" : undefined}>
      <div className="afk-row-head">
        <span className="flex min-w-0 items-center gap-1.5">
          {labelNode}
          {info ? <InfoTip text={info} /> : null}
        </span>
        {!stacked && control ? <div className="afk-row-control">{control}</div> : null}
      </div>
      {stacked && control ? <div className="mt-2">{control}</div> : null}
      {hint ? <div className="afk-row-hint">{hint}</div> : null}
    </div>
  );
}

/**
 * O (i) com a ajuda longa: abre no hover e no foco do teclado; o leitor de
 * tela lê o texto inteiro pelo nome do botão.
 */
export function InfoTip({ text }: { text: string }) {
  return (
    <Tooltip content={text} maxWidth={300}>
      <button type="button" aria-label={text} className="afk-info">
        <Info size={13} strokeWidth={1.9} aria-hidden />
      </button>
    </Tooltip>
  );
}

/** Texto longo que se lê uma vez: fechado atrás de um título. */
export function Disclosure({ summary, children, testId }: { summary: string; children: ReactNode; testId?: string }) {
  return (
    <details className="afk-disclosure group" data-testid={testId}>
      <summary>
        <ChevronRight size={13} strokeWidth={2} aria-hidden className="afk-disclosure-chevron" />
        {summary}
      </summary>
      <div className="afk-disclosure-body">{children}</div>
    </details>
  );
}

/** O título da área de cartões do centro, com a contagem e as ações à direita. */
export function CenterHeading({
  title,
  count,
  actions,
  id,
}: {
  title: string;
  count?: ReactNode;
  actions?: ReactNode;
  id?: string;
}) {
  return (
    <div className="afk-center-heading">
      <h3 id={id} className="afk-section-label !m-0">
        {title}
      </h3>
      {count !== undefined && count !== null ? <span className="afk-count">{count}</span> : null}
      <span className="afk-heading-rule" aria-hidden />
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

/**
 * Interruptor de uma linha do painel. Mesmo papel do `ToggleRow` (botão com
 * `aria-pressed` e o rótulo como nome), no desenho das linhas do painel.
 */
export function PanelToggle({
  label,
  checked,
  onChange,
  info,
  hint,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  info?: string;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const t = useTr();
  const name = t(label);
  return (
    <PanelRow
      label={name}
      info={info}
      hint={hint}
      control={
        <button
          type="button"
          aria-pressed={checked}
          aria-label={name}
          disabled={disabled}
          onClick={() => onChange(!checked)}
          className="shrink-0 rounded-full outline-none focus-visible:shadow-[var(--focus-ring)] disabled:opacity-50"
        >
          <span className="ui-switch" aria-hidden="true" data-on={checked ? "true" : "false"} />
        </button>
      }
    />
  );
}

/**
 * A opção Random de um tempo, no desenho do painel: a linha com o interruptor
 * e, ligada, o teto embaixo. Mesmos nomes acessíveis do `RandomRange`
 * ("Random: Send every"), que segue nas outras telas.
 */
export function PanelRandom({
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
  ariaLabel: string;
  topLabel?: string;
  children: ReactNode;
}) {
  const t = useTr();
  return (
    <div className="afk-row">
      <div className="afk-row-head">
        <span className="afk-row-label">{t("Random")}</span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`${t("Random")}: ${ariaLabel}`}
          disabled={disabled}
          onClick={() => onToggle(!enabled)}
          className="shrink-0 rounded-full outline-none focus-visible:shadow-[var(--focus-ring)] disabled:opacity-50"
        >
          <span aria-hidden="true" data-on={enabled} className="ui-switch block" />
        </button>
      </div>
      {enabled ? (
        <div className="afk-row-head mt-2">
          <span className="afk-row-hint !mt-0">{topLabel ?? t("Up to")}</span>
          <div className="afk-row-control">{children}</div>
        </div>
      ) : null}
      <div className="afk-row-hint">
        {enabled ? t("A new time between the two, every time.") : t("Off: always the same time.")}
      </div>
    </div>
  );
}

/** Campo numérico curto do painel (minutos, segundos). */
export const PANEL_NUMBER = "ui-field ui-field-sm w-full text-end tabular-nums disabled:opacity-60";
