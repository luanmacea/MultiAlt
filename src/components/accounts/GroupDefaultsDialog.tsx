import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { groupLabel } from "../../types";
import {
  GD_FIELDS,
  GROUP_DEFAULTS_KEY,
  GROUP_SETTINGS,
  accountHasOwn,
  defaultsForGroup,
  groupDefaultsKey,
  withGroupDefaults,
  type GroupDefaultValues,
} from "../../utils/groupDefaults";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Select";

/** O JSON das FastFlags do grupo é um objeto não vazio? (vazio = ainda não digitou). */
export function fastFlagsJsonError(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed !== "object" || parsed === null || Array.isArray(parsed);
  } catch {
    return true;
  }
}

/**
 * Padrões de um grupo (grátis, 05/12/2026): FPS, qualidade, FastFlags, teto de
 * memória, CPU e reconexão para todas as contas do grupo de uma vez. A conta
 * com valor próprio continua com o dela; campo vazio aqui = segue o global.
 *
 * Gravar é **uma** escrita no INI (`General.GroupDefaults`): nenhuma conta é
 * regravada, então credencial nenhuma passa por aqui. O launch lê os padrões
 * na hora de abrir cada conta (data/accounts/group_defaults.rs).
 */
export function GroupDefaultsDialog({ group, open, onClose }: { group: string; open: boolean; onClose: () => void }) {
  const t = useTr();
  const store = useStore();
  const raw = store.settings?.General?.[GROUP_DEFAULTS_KEY];
  const [draft, setDraft] = useState<GroupDefaultValues>({});

  useEffect(() => {
    if (open) setDraft(defaultsForGroup(raw, group));
    // Só ao abrir: o que a pessoa digita não é trocado por baixo dela.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, group]);

  useEscapeStack(open, onClose);
  if (!open) return null;

  const key = groupDefaultsKey(group);
  const members = store.accounts.filter((a) => groupDefaultsKey(a.Group) === key);
  const withOwn = members.filter((a) => GROUP_SETTINGS.some((s) => accountHasOwn(s, a.Fields))).length;
  const flagsMode = draft[GD_FIELDS.fastFlagsMode] ?? "";
  const flagsBroken = flagsMode === "custom" && fastFlagsJsonError(draft[GD_FIELDS.fastFlags] ?? "");

  const set = (name: string, value: string) => setDraft((prev) => ({ ...prev, [name]: value }));

  async function save(values: GroupDefaultValues) {
    await store.updateSetting("General", GROUP_DEFAULTS_KEY, withGroupDefaults(raw, group, values));
    onClose();
  }

  const row = (label: string, control: ReactNode) => (
    <div className="flex items-center gap-2">
      <span className="theme-muted text-[12px] w-32 shrink-0">{label}</span>
      <div className="flex-1 min-w-0">{control}</div>
    </div>
  );
  const global = t("Global");

  // Num portal: aberto de dentro da lista de contas, o teclado dela (Ctrl+A,
  // setas) pegaria o que se digita nos campos daqui.
  return createPortal(
    <Dialog
      title={t("Group defaults: {{group}}", { group: groupLabel(group, t) })}
      onClose={onClose}
      size="md"
      testId="group-defaults-dialog"
      trapFocus
      footerStart={
        <Button size="sm" variant="ghost" onClick={() => void save({})}>
          {t("Clear group defaults")}
        </Button>
      }
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button size="sm" onClick={() => void save(draft)} disabled={flagsBroken}>
            {t("Save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2.5">
        <p className="text-[12px] theme-muted">
          {t("Every account in this group uses these values unless it has its own. Empty fields follow the global settings.")}
        </p>
        <p className="text-[12px] theme-muted" data-testid="group-defaults-members">
          {t("{{count}} accounts in this group, {{own}} with their own values for some of these settings.", {
            count: members.length,
            own: withOwn,
          })}
        </p>

        {row(
          t("FPS"),
          <input
            value={draft[GD_FIELDS.maxFps] ?? ""}
            inputMode="numeric"
            placeholder={global}
            aria-label={t("FPS")}
            onChange={(e) => set(GD_FIELDS.maxFps, e.target.value.replace(/[^0-9]/g, ""))}
            className="w-full sidebar-input"
          />
        )}
        {row(
          t("Quality"),
          <Select
            value={draft[GD_FIELDS.graphics] ?? ""}
            ariaLabel={t("Quality")}
            options={[
              { value: "", label: global },
              { value: "auto", label: t("Automatic") },
              ...Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
            ]}
            onChange={(v) => set(GD_FIELDS.graphics, v)}
          />
        )}
        {row(
          t("FastFlags"),
          <Select
            value={flagsMode}
            ariaLabel={t("FastFlags")}
            options={[
              { value: "", label: global },
              { value: "off", label: t("No FastFlags") },
              { value: "custom", label: t("Custom FastFlags") },
            ]}
            onChange={(v) => set(GD_FIELDS.fastFlagsMode, v)}
          />
        )}
        {flagsMode === "custom" && (
          <div className="flex flex-col gap-1 ps-[8.5rem]">
            <textarea
              value={draft[GD_FIELDS.fastFlags] ?? ""}
              rows={4}
              spellCheck={false}
              aria-label={t("FastFlags for this group")}
              placeholder='{"FFlagExample": true}'
              onChange={(e) => set(GD_FIELDS.fastFlags, e.target.value)}
              className="w-full sidebar-input font-mono text-[11px]"
            />
            {flagsBroken && (
              <p role="alert" className="text-[11px] text-amber-300/90">
                {t("This is not a JSON object. Fix it or switch FastFlags back to Global.")}
              </p>
            )}
          </div>
        )}
        {row(
          t("Memory limit (MB)"),
          <input
            value={draft[GD_FIELDS.memoryLimit] ?? ""}
            inputMode="numeric"
            placeholder={global}
            aria-label={t("Memory limit (MB)")}
            onChange={(e) => set(GD_FIELDS.memoryLimit, e.target.value.replace(/[^0-9]/g, ""))}
            className="w-full sidebar-input"
          />
        )}
        {/* Com "fechar acima do limite" ligado, um teto de grupo baixo fecha várias contas de uma vez. */}
        {Number(draft[GD_FIELDS.memoryLimit] ?? "0") > 0 && (
          <p className="text-[11px] text-amber-300/90 ps-[8.5rem]" data-testid="group-memory-warning">
            {t("If closing clients above the limit is on, a low group limit can close many accounts of this group at once.")}
          </p>
        )}
        {row(
          t("CPU priority"),
          <Select
            value={draft[GD_FIELDS.cpuPriority] ?? ""}
            ariaLabel={t("CPU priority")}
            options={[
              { value: "", label: global },
              { value: "high", label: t("High") },
              { value: "normal", label: t("Normal") },
              { value: "low", label: t("Low") },
            ]}
            onChange={(v) => set(GD_FIELDS.cpuPriority, v)}
          />
        )}
        {row(
          t("CPU limit (cores)"),
          <input
            value={draft[GD_FIELDS.cpuCap] ?? ""}
            inputMode="decimal"
            placeholder={global}
            aria-label={t("CPU limit (cores)")}
            onChange={(e) => set(GD_FIELDS.cpuCap, e.target.value.replace(/[^0-9.,]/g, ""))}
            className="w-full sidebar-input"
          />
        )}
        {row(
          t("Auto reconnect"),
          <Select
            value={draft[GD_FIELDS.autoReconnect] ?? ""}
            ariaLabel={t("Auto reconnect")}
            options={[
              { value: "", label: global },
              { value: "true", label: t("On") },
              { value: "false", label: t("Off") },
            ]}
            onChange={(v) => set(GD_FIELDS.autoReconnect, v)}
          />
        )}
        <p className="text-[11px] theme-muted">
          {t("0 MB means no memory limit. The limits and reconnect only act on clients the app opened.")}
        </p>
      </div>
    </Dialog>,
    document.body
  );
}
