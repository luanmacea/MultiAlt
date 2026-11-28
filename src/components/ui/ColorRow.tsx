import { useTr } from "../../i18n/text";

/**
 * Linha de cor da página Theme: rótulo, uma amostra com o seletor nativo
 * invisível por cima e o campo de texto com o valor cru (que pode ser qualquer
 * cor CSS; o seletor só entende `#rrggbb`).
 */
const SHORT_HEX = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const LONG_HEX = /^#[0-9a-f]{6}$/i;

/** O que o `<input type="color">` aceita: só `#rrggbb`. */
function pickerValue(value: string): string {
  if (LONG_HEX.test(value)) return value;
  const short = SHORT_HEX.exec(value);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return "#000000";
}

/** Cores que a amostra sabe pintar; o resto fica transparente. */
function swatchPaint(value: string): string {
  if (LONG_HEX.test(value) || SHORT_HEX.test(value)) return value;
  if (/^rgba?\(/i.test(value)) return value;
  return "transparent";
}

export function ColorRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTr();
  const name = t(label);
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <span className="ui-label">{name}</span>
      <div className="flex shrink-0 items-center gap-2">
        <span
          className="relative block h-6 w-6 overflow-hidden rounded border border-[var(--hairline-strong)]"
          style={{ background: swatchPaint(value) }}
        >
          <input
            type="color"
            aria-label={name}
            value={pickerValue(value)}
            onChange={(event) => onChange(event.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </span>
        <input
          type="text"
          aria-label={`${name} (hex)`}
          value={value}
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          className="ui-field ui-field-sm w-28 font-mono"
        />
      </div>
    </div>
  );
}
