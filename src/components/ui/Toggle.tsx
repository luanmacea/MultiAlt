import { useId, type KeyboardEvent, type ReactNode } from "react";
import { trNode, useTr } from "../../i18n/text";
import { ProBadge } from "../../pro/ProBadge";
import type { ProFeatureCode } from "../../pro/catalog";
import { useFieldLayout } from "./fieldLayout";

/**
 * Linha liga/desliga. A linha inteira é o interruptor (`role="switch"`): clique,
 * Espaço ou Enter invertem o valor. O nome acessível é só o rótulo; a descrição
 * entra como descrição. O selo PRO fica ao lado do rótulo, fora do nome.
 */
interface ToggleProps {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: ReactNode;
  description?: string;
  disabled?: boolean;
  proFeature?: ProFeatureCode;
}

export function Toggle({ checked, onChange, label, description, disabled = false, proFeature }: ToggleProps) {
  const t = useTr();
  const layout = useFieldLayout();
  const labelId = useId();
  const hintId = useId();

  const flip = () => {
    if (!disabled) onChange(!checked);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    flip();
  };

  const settings = layout === "settings";
  const labelClass = settings ? "set-row-label" : "ui-label block";
  const hintClass = settings ? "set-row-hint" : "ui-hint block";
  const text = trNode(label, t);

  const labelEl = proFeature ? (
    <span className={`${labelClass} flex flex-wrap items-center gap-x-2 gap-y-1`}>
      <span id={labelId}>{text}</span>
      <ProBadge feature={proFeature} className="shrink-0" />
    </span>
  ) : (
    <span id={labelId} className={labelClass}>
      {text}
    </span>
  );

  const hintEl = description ? (
    <span id={hintId} className={hintClass}>
      {t(description)}
    </span>
  ) : null;

  const knob = <span className="ui-switch shrink-0" aria-hidden="true" data-on={checked ? "true" : "false"} />;

  const switchProps = {
    role: "switch" as const,
    "aria-checked": checked,
    "aria-labelledby": labelId,
    "aria-describedby": description ? hintId : undefined,
    "aria-disabled": disabled ? (true as const) : undefined,
    tabIndex: disabled ? -1 : 0,
    onClick: flip,
    onKeyDown,
  };

  if (settings) {
    return (
      <div {...switchProps} className="set-row set-row-switch">
        <span className="set-row-text">
          {labelEl}
          {hintEl}
        </span>
        {knob}
      </div>
    );
  }

  return (
    <div
      {...switchProps}
      className={`flex items-start gap-3 rounded-md px-2 py-1.5 select-none outline-none focus-visible:shadow-[var(--focus-ring)] ${
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-[var(--row-hover)]"
      }`}
    >
      <span className="mt-0.5">{knob}</span>
      <span className="flex-1 min-w-0">
        {labelEl}
        {hintEl}
      </span>
    </div>
  );
}
