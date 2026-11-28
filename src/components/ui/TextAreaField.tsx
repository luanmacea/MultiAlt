import { useTr } from "../../i18n/text";
import { useFieldLayout } from "./fieldLayout";

/** Linha de configuração com texto longo (JSON, listas). */
interface TextAreaFieldProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  rows?: number;
  disabled?: boolean;
  error?: string | null;
  description?: string;
}

export function TextAreaField({
  value,
  onChange,
  label,
  placeholder,
  rows = 5,
  disabled = false,
  error,
  description,
}: TextAreaFieldProps) {
  const t = useTr();
  const settings = useFieldLayout() === "settings";
  const name = t(label);

  const area = (
    <textarea
      aria-label={name}
      value={value}
      rows={rows}
      placeholder={placeholder ? t(placeholder) : undefined}
      spellCheck={false}
      disabled={disabled}
      aria-invalid={error ? true : undefined}
      onChange={(event) => onChange(event.target.value)}
      className={settings ? "ui-field set-row-input set-row-code w-full" : "ui-field w-full resize-y font-mono text-xs"}
    />
  );
  const problem = error ? <p className="mt-1 text-xs text-red-400">{t(error)}</p> : null;

  if (settings) {
    return (
      <div className="set-row set-row-stack" data-disabled={disabled ? "" : undefined}>
        <span className="set-row-label">{name}</span>
        {description && <span className="set-row-hint">{t(description)}</span>}
        {area}
        {problem}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="ui-label">{name}</span>
      {description && <span className="ui-hint">{t(description)}</span>}
      {area}
      {problem}
    </div>
  );
}
