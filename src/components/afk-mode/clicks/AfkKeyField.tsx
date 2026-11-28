import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { useTr } from "../../../i18n/text";
import { useEscapeStack } from "../../../hooks/useEscapeStack";
import { afkKeyLabel } from "./afkKeyLabels";
import {
  AFK_KEY_PRESETS,
  afkCaptureKeyDown,
  afkCaptureKeyUp,
  checkAfkKey,
  type AfkCapturePending,
  type AfkCaptureStep,
  type AfkKeyRefusal,
} from "./afkKeyCapture";

interface AfkKeyFieldProps {
  value: string;
  /** Vocabulário do backend (`get_afk_keys`). */
  baseKeys: readonly string[];
  disabled: boolean;
  onChange: (key: string) => void;
}

const CHIP =
  "px-2 py-0.5 text-[11px] rounded-md border theme-border bg-[var(--buttons-bg)] text-[var(--buttons-fg)] hover:brightness-110 transition disabled:opacity-50 disabled:cursor-not-allowed";

/**
 * Campo "clique e aperte a tecla" do Modo AFK (regras em `afkKeyCapture.ts`).
 * Esperando, o campo engole as teclas (nenhum atalho do app dispara) e o Esc
 * entra pela pilha do Escape, então cancela a captura sem fechar a tela.
 * Clicar fora, trocar de janela ou sair da tela também cancela, mantendo a
 * tecla de antes.
 */
export function AfkKeyField({ value, baseKeys, disabled, onChange }: AfkKeyFieldProps) {
  const t = useTr();
  const [capturing, setCapturing] = useState(false);
  const [refusal, setRefusal] = useState<{ reason: AfkKeyRefusal; shown: string } | null>(null);
  const pending = useRef<AfkCapturePending | null>(null);
  // Depois de gravar, o "soltar" da mesma tecla não pode virar clique no botão
  // (Espaço e Enter clicam no keyup) e recomeçar a captura.
  const swallowNextKeyUp = useRef(false);

  const stop = () => {
    pending.current = null;
    setCapturing(false);
  };

  useEscapeStack(capturing, stop);

  useEffect(() => {
    if (!capturing) return;
    window.addEventListener("blur", stop);
    return () => window.removeEventListener("blur", stop);
  }, [capturing]);

  useEffect(() => {
    if (disabled && capturing) stop();
  }, [disabled, capturing]);

  const apply = (step: AfkCaptureStep | null) => {
    if (!step) return;
    switch (step.kind) {
      case "wait":
        pending.current = { modifier: step.modifier, seen: step.seen };
        return;
      case "cancel":
        stop();
        return;
      case "save":
        setRefusal(null);
        swallowNextKeyUp.current = true;
        stop();
        if (step.key !== value) onChange(step.key);
        return;
      case "refuse":
        // Continua esperando: a pessoa tenta outra tecla na hora.
        pending.current = null;
        setRefusal({ reason: step.reason, shown: step.shown });
        return;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!capturing) return;
    // O Esc sobe até a pilha do Escape (`useEscapeStack`), que cancela.
    if (e.key === "Escape" || e.code === "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    apply(afkCaptureKeyDown(e, baseKeys, pending.current));
  };

  const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (swallowNextKeyUp.current) {
      swallowNextKeyUp.current = false;
      e.preventDefault();
      return;
    }
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    apply(afkCaptureKeyUp(e, pending.current, baseKeys));
    // Gravou no próprio "soltar": não há outro keyup desta tecla para engolir.
    swallowNextKeyUp.current = false;
  };

  const refusalText = (r: { reason: AfkKeyRefusal; shown: string }): string => {
    switch (r.reason) {
      case "closesClient":
        return t("Alt+F4 closes the Roblox window, so AFK mode never sends it.");
      case "reserved":
        return t("Windows keeps {{key}} for itself, so it would never reach Roblox.", { key: r.shown });
      case "windowsKey":
        return t("The Windows key opens the Start menu, so AFK mode never sends it.");
      case "modifiersOnly":
        return t("Hold Ctrl, Shift or Alt and press another key with it.");
      default:
        return t("AFK mode can't send {{key}}. Use a letter, a number, an arrow, F1–F12, Space, Enter or Tab.", {
          key: r.shown,
        });
    }
  };

  // Valor antigo gravado em minúsculas ("space") aparece como a tecla capturada
  // ("Space"); só a exibição muda: o INI e o que vai para o backend continuam iguais.
  const checked = value ? checkAfkKey(value, baseKeys) : null;
  const shownValue = checked?.ok ? checked.key : value;
  const shown = capturing
    ? t("Press a key... (Esc cancels)")
    : value
      ? t(afkKeyLabel(shownValue))
      : t("Click, then press a key");

  return (
    <div className="flex-1 min-w-0 flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label={t("Key to send")}
          aria-pressed={capturing}
          disabled={disabled}
          onClick={() => {
            if (capturing) return;
            setRefusal(null);
            pending.current = null;
            setCapturing(true);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onBlur={() => {
            if (capturing) stop();
          }}
          className={`ui-field ui-field-sm flex-1 min-w-0 truncate text-start disabled:opacity-50 disabled:cursor-not-allowed ${
            capturing ? "!border-sky-400 text-sky-300" : value ? "" : "theme-muted"
          }`.trim()}
        >
          {shown}
        </button>
        {value && !capturing && !disabled ? (
          <button
            type="button"
            onClick={() => {
              setRefusal(null);
              onChange("");
            }}
            aria-label={t("Clear the key")}
            title={t("Clear the key")}
            className="p-1 rounded-md theme-muted hover:text-[var(--panel-fg)] transition"
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {AFK_KEY_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={disabled}
            aria-pressed={shownValue === preset}
            onClick={() => {
              setRefusal(null);
              stop();
              if (preset !== value) onChange(preset);
            }}
            className={CHIP}
          >
            {t(afkKeyLabel(preset))}
          </button>
        ))}
      </div>
      {refusal && capturing ? (
        <div role="alert" className="text-[11px] text-amber-300/90 leading-4">
          {refusalText(refusal)}
        </div>
      ) : null}
    </div>
  );
}
