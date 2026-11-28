import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTr } from "../../i18n/text";

/**
 * Campo numérico de texto. Enquanto a pessoa digita, o texto é um rascunho e o
 * número lido dele (preso aos limites e arredondado) sai em `onChange`, ao vivo.
 * A confirmação (`onCommit`) vem no blur, no Enter, nas setas e no stepper.
 * Escape joga o rascunho fora sem confirmar.
 */
interface NumericInputProps extends Partial<Record<"min" | "max" | "step", number>> {
  value: number;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  integer?: true | boolean;
  disabled?: boolean;
  showStepper?: boolean;
  className?: string;
  containerClassName?: string;
  incrementLabel?: string;
  decrementLabel?: string;
  ariaLabel?: string;
}

/** Casas decimais de um número, inclusive escrito em notação exponencial. */
function decimalsOf(n: number): number {
  const text = String(n).toLowerCase();
  const [mantissa, exponent] = text.split("e");
  const fraction = mantissa.split(".")[1] ?? "";
  const shift = exponent ? -Number(exponent) : 0;
  return Math.max(0, fraction.length + shift);
}

function readDraft(text: string): number | null {
  const cleaned = text.replace(/\s+/g, "").replace(",", ".");
  if (cleaned === "" || cleaned === "-" || cleaned === "." || cleaned === "-.") return null;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export function NumericInput({
  value,
  onChange,
  onCommit,
  min,
  max,
  step,
  integer,
  disabled,
  showStepper,
  className,
  containerClassName = "relative w-full",
  incrementLabel,
  decrementLabel,
  ariaLabel,
}: NumericInputProps) {
  const t = useTr();
  const stepSize = typeof step === "number" && Number.isFinite(step) && step > 0 ? step : 1;
  const places = decimalsOf(stepSize);
  const wholeNumbers = integer ?? Number.isInteger(stepSize);

  const normalize = (n: number): number => {
    let out = n;
    if (min !== undefined && out < min) out = min;
    if (max !== undefined && out > max) out = max;
    return wholeNumbers ? Math.round(out) : Number(out.toFixed(places));
  };

  const format = (n: number): string => {
    if (wholeNumbers) return String(Math.round(n));
    const fixed = n.toFixed(places);
    return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
  };

  const [text, setText] = useState(() => format(value));
  const editing = useRef(false);
  // Blur provocado por nós mesmos (Enter já confirmou; Escape descarta).
  const quietBlur = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const shownForValue = format(value);
  useEffect(() => {
    if (!editing.current) setText(shownForValue);
  }, [shownForValue]);

  const settle = (result: number) => {
    editing.current = false;
    setText(format(result));
    if (result !== value) onChange(result);
    onCommit?.(result);
  };

  const commitDraft = () => {
    const parsed = readDraft(text);
    settle(normalize(parsed ?? value));
  };

  const leaveQuietly = () => {
    quietBlur.current = true;
    inputRef.current?.blur();
    quietBlur.current = false;
  };

  const stepBy = (direction: 1 | -1) => {
    if (disabled) return;
    settle(normalize(value + direction * stepSize));
  };

  const onType = (event: ChangeEvent<HTMLInputElement>) => {
    editing.current = true;
    const next = event.target.value;
    setText(next);
    const parsed = readDraft(next);
    if (parsed === null) return;
    const reported = normalize(parsed);
    if (reported !== value) onChange(reported);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "Enter":
        commitDraft();
        leaveQuietly();
        break;
      case "Escape":
        event.preventDefault();
        editing.current = false;
        setText(format(value));
        leaveQuietly();
        break;
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        stepBy(event.key === "ArrowUp" ? 1 : -1);
        break;
    }
  };

  const onBlur = () => {
    if (quietBlur.current) return;
    commitDraft();
  };

  return (
    <div className={containerClassName}>
      <input
        ref={inputRef}
        type="text"
        aria-label={ariaLabel}
        inputMode={wholeNumbers ? "numeric" : "decimal"}
        className={className}
        disabled={disabled}
        value={text}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={onType}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      />
      {showStepper && (
        <div className="absolute inset-y-0 end-1 flex flex-col justify-center">
          <button
            type="button"
            tabIndex={-1}
            aria-label={incrementLabel ?? t("Increment")}
            disabled={disabled}
            onClick={() => stepBy(1)}
            className="flex h-3.5 w-4 items-center justify-center opacity-70 hover:opacity-100 disabled:opacity-30"
          >
            <ChevronUp size={11} aria-hidden="true" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label={decrementLabel ?? t("Decrement")}
            disabled={disabled}
            onClick={() => stepBy(-1)}
            className="flex h-3.5 w-4 items-center justify-center opacity-70 hover:opacity-100 disabled:opacity-30"
          >
            <ChevronDown size={11} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
