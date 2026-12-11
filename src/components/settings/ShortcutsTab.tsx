import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { UseSettingsReturn } from "../../hooks/useSettings";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import {
  DEFAULT_SHORTCUTS,
  READ_ONLY_SHORTCUTS,
  SHORTCUTS_SECTION,
  SHORTCUT_IDS,
  SHORTCUT_LABELS,
  comboFromEvent,
  findConflict,
  resolveShortcuts,
  type ShortcutId,
} from "../../shortcuts/shortcuts";
import { Button } from "../ui/Button";
import { SettingRow, SettingsPane } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";

/**
 * Settings › Shortcuts (item 18 do lote de referência, 06/12/2026):
 * trocar ou desligar cada atalho do app, e a lista dos que já existiam (só
 * leitura). Grava em `[Shortcuts] <id>` pelo store, para o atalho novo valer
 * na hora (useAppShortcuts lê `store.settings`). Doc: docs/features/shortcuts.md.
 */

function Keys({ combo }: { combo: string }) {
  // "Ctrl+," vira as teclas Ctrl e ","; o "+" do fim nunca é tecla (parseCombo recusa).
  return (
    <span className="inline-flex items-center gap-1">
      {combo.split("+").map((part, i) => (
        <kbd key={`${part}:${i}`} className="ui-kbd">
          {part}
        </kbd>
      ))}
    </span>
  );
}

const MODIFIER_CODES = new Set(["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight", "OSLeft", "OSRight"]);

export function ShortcutsTab(_props: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  const map = resolveShortcuts(store.settings?.[SHORTCUTS_SECTION]);
  const [capturing, setCapturing] = useState<ShortcutId | null>(null);
  const [problem, setProblem] = useState<{ id: ShortcutId; text: string } | null>(null);

  const save = (id: ShortcutId, combo: string) => {
    if (combo !== "") {
      const conflict = findConflict(map, id, combo);
      if (conflict === "reserved") {
        setProblem({ id, text: t("Windows or MultiAlt already use {{keys}}.", { keys: combo }) });
        return;
      }
      if (conflict) {
        setProblem({ id, text: t("Already used by {{name}}.", { name: t(SHORTCUT_LABELS[conflict]) }) });
        return;
      }
    }
    setProblem(null);
    void store.updateSetting(SHORTCUTS_SECTION, id, combo);
  };

  const onCaptureKey = (id: ShortcutId, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    // Nada do que se aperta aqui chega aos atalhos do app nem ao resto da tela.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" || event.code === "Escape") {
      setCapturing(null);
      return;
    }
    if (MODIFIER_CODES.has(event.code)) return;
    const combo = comboFromEvent(event);
    setCapturing(null);
    if (!combo) {
      setProblem({ id, text: t("Hold Ctrl or Alt with the key (only F1–F24 work alone).") });
      return;
    }
    save(id, combo);
  };

  return (
    <SettingsPane>
      <SettingsGroup
        id="shortcuts-app"
        title={t("App shortcuts")}
        description={t("They work while the MultiAlt window is in front and you're not typing in a box. Click a shortcut, then press the new keys; Esc cancels.")}
      >
        {SHORTCUT_IDS.map((id) => {
          const combo = map[id];
          const isCapturing = capturing === id;
          const error = problem?.id === id ? problem.text : null;
          return (
            <SettingRow
              key={id}
              testId={`shortcut-row-${id}`}
              label={t(SHORTCUT_LABELS[id])}
              description={
                error ? (
                  <span role="alert" className="text-[var(--status-invalid-ink)]" data-testid="shortcut-conflict">
                    {error}
                  </span>
                ) : undefined
              }
              control={
                <span className="inline-flex items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={t("Change the shortcut: {{name}}", { name: t(SHORTCUT_LABELS[id]) })}
                    aria-pressed={isCapturing}
                    onClick={() => {
                      setProblem(null);
                      setCapturing(isCapturing ? null : id);
                    }}
                    onKeyDown={isCapturing ? (e) => onCaptureKey(id, e) : undefined}
                    onBlur={() => isCapturing && setCapturing(null)}
                    data-testid={`shortcut-capture-${id}`}
                  >
                    {isCapturing ? t("Press keys…") : combo ? <Keys combo={combo} /> : <span className="theme-muted">{t("Off")}</span>}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={combo === DEFAULT_SHORTCUTS[id]}
                    onClick={() => save(id, DEFAULT_SHORTCUTS[id])}
                    data-testid={`shortcut-reset-${id}`}
                  >
                    {t("Reset")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={combo === ""}
                    onClick={() => save(id, "")}
                    data-testid={`shortcut-off-${id}`}
                  >
                    {t("Turn off")}
                  </Button>
                </span>
              }
            />
          );
        })}
      </SettingsGroup>
      <SettingsGroup
        id="shortcuts-builtin"
        title={t("Built-in shortcuts")}
        description={t("These are fixed and can't be changed.")}
      >
        {READ_ONLY_SHORTCUTS.map((item) => (
          <SettingRow
            key={item.combo}
            label={t(item.label)}
            proFeature={item.pro ? "overlay" : undefined}
            control={<Keys combo={item.combo} />}
          />
        ))}
      </SettingsGroup>
    </SettingsPane>
  );
}
