import { useTr } from "../../i18n/text";
import { ProLabel } from "../../pro/ProLabel";
import type { ProFeatureCode } from "../../pro/catalog";
import { useFieldLayout } from "./fieldLayout";

/**
 * Linha de configuração com texto curto. `pattern` (regex global) diz o que
 * tirar do que foi digitado antes de repassar.
 */
interface TextFieldProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  description?: string;
  placeholder?: string;
  pattern?: RegExp;
  disabled?: boolean;
  proFeature?: ProFeatureCode;
}

export function TextField({ value, onChange, label, description, placeholder, pattern, disabled = false, proFeature }: TextFieldProps) {
  const t = useTr();
  const settings = useFieldLayout() === "settings";
  const name = t(label);
  const shownLabel = proFeature ? <ProLabel code={proFeature}>{name}</ProLabel> : name;

  const input = (
    <input
      type="text"
      aria-label={name}
      value={value}
      placeholder={placeholder ? t(placeholder) : undefined}
      disabled={disabled}
      onChange={(event) => {
        const raw = event.target.value;
        onChange(pattern ? raw.replace(pattern, "") : raw);
      }}
      className={settings ? "ui-field set-row-input w-full" : "ui-field ui-field-sm min-w-0 flex-1"}
    />
  );

  if (settings) {
    return (
      <div className="set-row set-row-stack" data-disabled={disabled ? "" : undefined}>
        <span className="set-row-label">{shownLabel}</span>
        {description && <span className="set-row-hint">{t(description)}</span>}
        {input}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3">
      <span className="ui-label shrink-0">{name}</span>
      {input}
    </div>
  );
}
