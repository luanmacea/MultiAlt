import { useTr } from "../../i18n/text";
import { useState } from "react";
import { Select } from "../ui/Select";
import { useDisplayMonitors } from "../../hooks/useDisplayMonitors";
import {
  MIN_WINDOW_SIZE,
  clampSide,
  mainMonitor,
  matchSizePreset,
  maxWindowSize,
  sideOutOfRange,
  windowSizePresets,
  type SizePreset,
} from "../../utils/windowSizePresets";
import type { AccountLaunchOverrides } from "../../types";

const sizeText = (w: number, h: number) => `${w}×${h}`;

/**
 * Tamanho da janela de uma conta "em janela" (exceções de launch). Antes eram
 * dois campos soltos de largura e altura, e a pessoa tinha que adivinhar o
 * número (pedido do dono, 14/11/2026). Agora: tamanhos prontos, "metade" e
 * "um quarto" da tela calculados do monitor principal, e "Custom…" com os
 * números e os limites.
 *
 * Grava o mesmo par `ClientOverrideWindowWidth`/`Height` de antes; um par
 * antigo aparece como o preset que ele bate ou como Custom.
 */
export function AccountWindowSize({
  draft,
  setDraft,
  save,
}: {
  draft: AccountLaunchOverrides;
  setDraft: (next: AccountLaunchOverrides) => void;
  save: (next: AccountLaunchOverrides) => void;
}) {
  const t = useTr();
  const monitors = useDisplayMonitors();
  const main = mainMonitor(monitors);
  const presets = windowSizePresets(main ? { width: main.width, height: main.height } : null);
  const max = maxWindowSize(monitors);
  // "Custom…" escolhido fica escolhido enquanto se digita, mesmo se os números
  // passarem por um preset no caminho.
  const [customOpen, setCustomOpen] = useState(false);
  const choice = customOpen ? "custom" : matchSizePreset(draft.windowWidth, draft.windowHeight, presets);

  function presetLabel(p: SizePreset): string {
    const size = `${p.width} × ${p.height}`;
    if (p.kind === "half") return t("Half of my screen ({{size}})", { size });
    if (p.kind === "quarter") return t("Quarter of my screen ({{size}})", { size });
    return size;
  }

  function choose(value: string) {
    if (value === "custom") {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    const preset = presets.find((p) => p.id === value);
    save({
      ...draft,
      windowWidth: preset ? String(preset.width) : "",
      windowHeight: preset ? String(preset.height) : "",
    });
  }

  function saveCustom() {
    save({
      ...draft,
      windowWidth: clampSide(draft.windowWidth, MIN_WINDOW_SIZE.width, max.width),
      windowHeight: clampSide(draft.windowHeight, MIN_WINDOW_SIZE.height, max.height),
    });
  }

  const outOfRange =
    sideOutOfRange(draft.windowWidth, MIN_WINDOW_SIZE.width, max.width) ||
    sideOutOfRange(draft.windowHeight, MIN_WINDOW_SIZE.height, max.height);

  return (
    <>
      <div className="flex items-center gap-1.5">
        <span className="theme-muted text-[11px] w-16 shrink-0">{t("Size")}</span>
        <Select
          value={choice}
          ariaLabel={t("Window size")}
          options={[
            { value: "", label: t("Global") },
            ...presets.map((p) => ({ value: p.id, label: presetLabel(p) })),
            { value: "custom", label: t("Custom…") },
          ]}
          onChange={choose}
          className="flex-1 min-w-0"
        />
      </div>

      {choice === "custom" && (
        <div className="flex items-center gap-1.5">
          <span className="w-16 shrink-0" aria-hidden="true" />
          <input
            value={draft.windowWidth}
            inputMode="numeric"
            placeholder={t("width")}
            aria-label={t("Window width")}
            onChange={(e) => setDraft({ ...draft, windowWidth: e.target.value.replace(/[^0-9]/g, "") })}
            onBlur={saveCustom}
            onKeyDown={(e) => e.key === "Enter" && saveCustom()}
            className="flex-1 min-w-0 sidebar-input"
          />
          <span className="theme-muted text-[11px]" aria-hidden="true">
            ×
          </span>
          <input
            value={draft.windowHeight}
            inputMode="numeric"
            placeholder={t("height")}
            aria-label={t("Window height")}
            onChange={(e) => setDraft({ ...draft, windowHeight: e.target.value.replace(/[^0-9]/g, "") })}
            onBlur={saveCustom}
            onKeyDown={(e) => e.key === "Enter" && saveCustom()}
            className="flex-1 min-w-0 sidebar-input"
          />
        </div>
      )}

      {choice === "custom" && (
        <p className={`text-[11px] ps-[4.375rem] ${outOfRange ? "text-[var(--status-invalid-ink)]" : "theme-muted"}`}>
          {t("Between {{min}} and {{max}}. Out-of-range numbers are adjusted when you leave the field.", {
            min: sizeText(MIN_WINDOW_SIZE.width, MIN_WINDOW_SIZE.height),
            max: sizeText(max.width, max.height),
          })}
        </p>
      )}

      {main && (
        <p className="text-[11px] theme-muted ps-[4.375rem]">
          {t("Main screen: {{size}} without the taskbar.", { size: sizeText(main.width, main.height) })}
        </p>
      )}
    </>
  );
}
