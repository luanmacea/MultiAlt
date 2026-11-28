import { useId, type CSSProperties, type ReactNode } from "react";
import { useTr } from "../../i18n/text";
import type { ScriptUiElement } from "../../scripting/types";

type UiEvent = Record<string, unknown>;

interface ScriptUiRendererProps {
  scriptId: string;
  elements: ScriptUiElement[];
  onEvent: (scriptId: string, payload: UiEvent) => void;
  onStateChange: (elements: ScriptUiElement[]) => void;
}

// A cor do texto vem das classes `scr-ui-tone-*` do index.css (as tintas do tema).
const BADGE_TONES: Record<NonNullable<ScriptUiElement["tone"]>, string> = {
  default: "border-white/15 bg-white/5 text-[color:var(--panel-fg)]",
  success: "border-emerald-500/40 bg-emerald-500/10 scr-ui-tone-success",
  warn: "border-amber-500/40 bg-amber-500/10 scr-ui-tone-warn",
  error: "border-red-500/40 bg-red-500/10 scr-ui-tone-error",
  accent: "border-[var(--accent-color)]/40 bg-[var(--accent-color)]/10 scr-ui-tone-accent",
};

/** O número que um campo numérico mostra: número, texto convertido ou 0. */
function numericValue(value: ScriptUiElement["value"]): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const parsed = parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function widthStyle(element: ScriptUiElement): CSSProperties | undefined {
  return typeof element.width === "number" ? { width: `${element.width}px` } : undefined;
}

/** Um controle com rótulo visível ligado ao campo (o nome acessível dele). */
function Labelled({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="scr-ui-field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
    </div>
  );
}

function ElementView({
  element,
  emitChange,
  emitClick,
}: {
  element: ScriptUiElement;
  emitChange: (value: string | number | boolean) => void;
  emitClick: () => void;
}) {
  const t = useTr();
  const fieldId = useId();
  const caption = element.label ?? element.id;
  const style = widthStyle(element);

  switch (element.type) {
    case "divider":
      return <hr role="separator" className="scr-ui-divider border-0" />;
    case "badge":
      return (
        <span
          style={style}
          className={`inline-flex w-fit items-center rounded-full border px-2 py-0.5 text-[11.5px] ${
            BADGE_TONES[element.tone ?? "default"]
          }`}
        >
          {element.text ?? element.label ?? element.id}
        </span>
      );
    case "button":
      return (
        <button
          type="button"
          style={style}
          disabled={element.disabled}
          onClick={emitClick}
          className="ui-btn ui-btn-secondary ui-btn-sm w-fit"
        >
          {element.text ?? element.label ?? element.id}
        </button>
      );
    case "text":
      return (
        <Labelled label={caption} htmlFor={fieldId}>
          <input
            id={fieldId}
            type="text"
            style={style}
            className="ui-field"
            value={typeof element.value === "string" ? element.value : ""}
            placeholder={element.placeholder}
            disabled={element.disabled}
            onChange={(e) => emitChange(e.target.value)}
          />
        </Labelled>
      );
    case "textarea":
      return (
        <Labelled label={caption} htmlFor={fieldId}>
          <textarea
            id={fieldId}
            style={style}
            className="ui-field"
            rows={element.rows ?? 3}
            value={typeof element.value === "string" ? element.value : ""}
            placeholder={element.placeholder}
            disabled={element.disabled}
            onChange={(e) => emitChange(e.target.value)}
          />
        </Labelled>
      );
    case "number":
      return (
        <Labelled label={caption} htmlFor={fieldId}>
          <input
            id={fieldId}
            type="number"
            style={style}
            className="ui-field"
            value={numericValue(element.value)}
            min={element.min}
            max={element.max}
            step={element.step ?? 1}
            disabled={element.disabled}
            onChange={(e) => emitChange(numericValue(e.target.value))}
          />
        </Labelled>
      );
    case "toggle":
      return (
        <label className="scr-ui-check w-fit" style={style}>
          <input
            type="checkbox"
            checked={Boolean(element.value)}
            disabled={element.disabled}
            onChange={(e) => emitChange(e.target.checked)}
          />
          {element.label ?? element.text ?? element.id}
        </label>
      );
    case "select":
      return (
        <Labelled label={caption} htmlFor={fieldId}>
          <select
            id={fieldId}
            style={style}
            className="ui-field"
            value={String(element.value || "")}
            disabled={element.disabled}
            onChange={(e) => emitChange(e.target.value)}
          >
            {(element.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Labelled>
      );
    default:
      return (
        <span className="scr-ui-tone-warn text-[11.5px]">
          {t("Unsupported element: {{type}}", { type: String((element as { type: unknown }).type) })}
        </span>
      );
  }
}

/** Desenha a interface que um script montou com `ram.ui.set` (aba UI da página Scripts). */
export function ScriptUiRenderer({ scriptId, elements, onEvent, onStateChange }: ScriptUiRendererProps) {
  const t = useTr();

  if (elements.length === 0) {
    return <p className="scr-ui-empty">{t("No custom UI yet")}</p>;
  }

  const change = (id: string, value: string | number | boolean) => {
    onStateChange(elements.map((element) => (element.id === id ? { ...element, value } : element)));
    onEvent(scriptId, { id, action: "change", value });
  };

  return (
    <div className="scr-ui">
      {elements.map((element, index) => (
        <ElementView
          key={`${element.id}:${index}`}
          element={element}
          emitChange={(value) => change(element.id, value)}
          emitClick={() => onEvent(scriptId, { id: element.id, action: "click" })}
        />
      ))}
    </div>
  );
}
