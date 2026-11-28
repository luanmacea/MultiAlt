import { useTr } from "../../i18n/text";
import { ProLabel } from "../../pro/ProLabel";
import type { ProFeatureCode } from "../../pro/catalog";
import { useFieldLayout } from "./fieldLayout";
import { NumericInput } from "./NumericInput";

/**
 * Linha de configuração numérica: rótulo e dica, o campo (`NumericInput`) e a
 * unidade. Sem `step`, o campo é de inteiros; com `step` fracionário, decimal.
 */
interface NumberFieldProps {
  value: number;
  onChange: (value: number) => void;
  label: string;
  description?: string;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  disabled?: boolean;
  proFeature?: ProFeatureCode;
}

export function NumberField({
  value,
  onChange,
  label,
  description,
  min,
  max,
  step,
  suffix,
  disabled = false,
  proFeature,
}: NumberFieldProps) {
  const t = useTr();
  const settings = useFieldLayout() === "settings";
  const name = t(label);
  const shownLabel = proFeature ? <ProLabel code={proFeature}>{name}</ProLabel> : name;
  const unit = suffix ? t(suffix) : null;

  const field = (
    <NumericInput
      value={value}
      onChange={onChange}
      min={min}
      max={max}
      step={step ?? 1}
      integer={step === undefined || Number.isInteger(step)}
      disabled={disabled}
      ariaLabel={name}
      className="ui-field ui-field-sm ui-field-number w-full"
      containerClassName={settings ? "relative w-[88px]" : "relative w-20"}
    />
  );

  if (settings) {
    return (
      <div className="set-row" data-disabled={disabled ? "" : undefined}>
        <div className="set-row-text">
          <div className="set-row-label">{shownLabel}</div>
          {description && <div className="set-row-hint">{t(description)}</div>}
        </div>
        <div className="set-row-control">
          {field}
          {unit && <span className="set-row-unit">{unit}</span>}
        </div>
      </div>
    );
  }

  return (
    <div className={`flex items-center justify-between gap-3 ${disabled ? "opacity-60" : ""}`}>
      <div className="min-w-0">
        <div className="ui-label">{shownLabel}</div>
        {description && <div className="ui-hint">{t(description)}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {field}
        {unit && <span className="ui-hint">{unit}</span>}
      </div>
    </div>
  );
}
