import { useTr } from "../../i18n/text";

/**
 * Linha compacta da página Theme (e das abas do AFK): rótulo à esquerda e um
 * botão de pressionar à direita, desenhado como interruptor.
 */
export function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const t = useTr();
  const name = t(label);
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <span className="ui-label">{name}</span>
      <button
        type="button"
        aria-pressed={checked}
        aria-label={name}
        onClick={() => onChange(!checked)}
        className="shrink-0 rounded-full outline-none focus-visible:shadow-[var(--focus-ring)]"
      >
        <span className="ui-switch" aria-hidden="true" data-on={checked ? "true" : "false"} />
      </button>
    </div>
  );
}
