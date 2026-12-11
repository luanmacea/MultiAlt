import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useTr } from "../../i18n/text.ts";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { revealItem, useFitToViewport } from "./fitToViewport";

/**
 * Lista de escolha do app: um botão com cara de campo e, ao abrir, uma lista de
 * botões logo abaixo, dentro da mesma raiz (sem portal). As opções são botões
 * de propósito — as telas escolhem por `getByRole("button", { name })`.
 *
 * A lista cabe na janela (`useFitToViewport`): abre para cima quando embaixo
 * não há espaço e rola por dentro; a opção atual já aparece ao abrir.
 */
interface Choice {
  value: string;
  label: string;
  disabled?: boolean;
  /** Algo ao lado do rótulo na lista (ex.: o selo PRO). */
  badge?: ReactNode;
  /**
   * Troca o `onChange` desta opção: escolher só chama isto e fecha a lista, sem
   * mudar o valor. É como a build grátis mostra uma opção PRO travada (abre os
   * planos) em vez de escondê-la.
   */
  onPick?: () => void;
}

interface SelectProps {
  value: string;
  options: Choice[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
  /** `data-testid` do botão que abre a lista. */
  testId?: string;
}

export function Select({ value, options, onChange, className = "", disabled = false, ariaLabel, testId }: SelectProps) {
  const t = useTr();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const listVisible = isOpen && !disabled;

  useFitToViewport(listRef, listVisible, () => ({ anchor: buttonRef.current, placement: "below", offset: 6 }), [options.length]);
  useEffect(() => {
    if (listVisible) revealItem(listRef.current?.querySelector('[aria-current="true"]'));
  }, [listVisible]);

  // Só a lista aberta disputa o Escape; fechada, ele segue para quem está atrás.
  useEscapeStack(listVisible, () => setIsOpen(false));

  useEffect(() => {
    if (!listVisible) return;
    const onPressAnywhere = (event: MouseEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && root.contains(event.target)) return;
      setIsOpen(false);
    };
    document.addEventListener("mousedown", onPressAnywhere);
    return () => document.removeEventListener("mousedown", onPressAnywhere);
  }, [listVisible]);

  const current = options.find((choice) => choice.value === value);
  const shown = current?.label ? t(current.label) : t(value);

  const pick = (choice: Choice) => {
    if (choice.disabled) return;
    if (choice.onPick) choice.onPick();
    else onChange(choice.value);
    setIsOpen(false);
  };

  return (
    <div ref={rootRef} className={`relative ${className}`.trim()}>
      <button
        ref={buttonRef}
        type="button"
        className="ui-field ui-field-sm flex w-full items-center justify-between gap-2 text-start"
        aria-label={ariaLabel ? t(ariaLabel) : undefined}
        aria-expanded={listVisible}
        data-testid={testId}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setIsOpen((open) => !open);
        }}
      >
        <span className="min-w-0 truncate">{shown}</span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`shrink-0 opacity-70 transition-transform ${listVisible ? "rotate-180" : ""}`}
        />
      </button>
      {listVisible && (
        <div ref={listRef} className="ui-popover absolute start-0 top-full z-50 mt-1.5 w-max min-w-full max-h-72 overflow-y-auto p-1 animate-scale-in">
          {options.map((choice) => {
            const selected = choice.value === value;
            return (
              <button
                key={choice.value}
                type="button"
                className="ui-menu-item flex w-full items-center gap-2 whitespace-nowrap text-start"
                aria-current={selected ? "true" : undefined}
                disabled={choice.disabled}
                onClick={() => pick(choice)}
              >
                <span className="min-w-0 flex-1 truncate">{t(choice.label)}</span>
                {choice.badge ? <span className="shrink-0">{choice.badge}</span> : null}
                <Check size={13} aria-hidden="true" className={selected ? "shrink-0" : "shrink-0 invisible"} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
