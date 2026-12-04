import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useTr } from "../../i18n/text";
import { Button } from "./Button";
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
  /** Campo de senha: bolinhas, com o botão de olho para mostrar (a tela pode estar numa live). */
  masked?: boolean;
}

export function TextField({ value, onChange, label, description, placeholder, pattern, disabled = false, proFeature, masked = false }: TextFieldProps) {
  const t = useTr();
  const settings = useFieldLayout() === "settings";
  const name = t(label);
  const shownLabel = proFeature ? <ProLabel code={proFeature}>{name}</ProLabel> : name;
  const [reveal, setReveal] = useState(false);

  const field = (
    <input
      type={masked && !reveal ? "password" : "text"}
      autoComplete={masked ? "new-password" : undefined}
      spellCheck={masked ? false : undefined}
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
  const input = masked ? (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      {field}
      <Button
        iconOnly
        size="sm"
        variant="ghost"
        aria-label={reveal ? t("Hide password") : t("Show password")}
        aria-pressed={reveal}
        disabled={disabled}
        onClick={() => setReveal((v) => !v)}
      >
        {reveal ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
      </Button>
    </div>
  ) : (
    field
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
