import type { KeyboardEvent } from "react";
import { useTr } from "../../i18n/text";

/**
 * Campo pequeno das ferramentas de conta. `type="pin"` (o navegador trata como
 * texto) aceita só dígitos; uma mudança que passaria de `maxLength` é
 * descartada inteira; `masked` desenha o texto como bolinhas (Names hidden).
 */
export function UtilInput({
  value,
  onChange,
  placeholder,
  type = "text",
  maxLength,
  onKeyDown,
  masked = false,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  maxLength?: number;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  masked?: boolean;
}) {
  const t = useTr();
  return (
    <input
      type={type}
      value={value}
      placeholder={placeholder ? t(placeholder) : undefined}
      spellCheck={false}
      autoComplete="off"
      onKeyDown={onKeyDown}
      onChange={(event) => {
        const next = event.target.value;
        if (maxLength !== undefined && next.length > maxLength) return;
        onChange(type === "pin" ? next.replace(/\D+/g, "") : next);
      }}
      className={masked ? "ui-field ui-field-sm w-full masked-input" : "ui-field ui-field-sm w-full"}
    />
  );
}
