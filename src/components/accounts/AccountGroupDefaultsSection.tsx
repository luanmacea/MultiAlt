import { useState } from "react";
import { useStore } from "../../store";
import { useTr } from "../../i18n/text";
import { groupLabel, type Account } from "../../types";
import {
  GD_FIELDS,
  GROUP_DEFAULTS_KEY,
  GROUP_SETTINGS,
  defaultsForGroup,
  fieldsWithoutOwn,
  groupHas,
  settingSource,
  type GroupSetting,
} from "../../utils/groupDefaults";
import { formatMemoryMb, parseMemoryLimit } from "../../utils/memoryLimit";
import i18n from "../../i18n";
import { SidebarSection } from "./SidebarSection";
import { GroupDefaultsDialog } from "./GroupDefaultsDialog";

type Translate = ReturnType<typeof useTr>;

/** Rótulo de cada linha (chamadas literais, para o extrator de chaves). */
function settingLabel(setting: GroupSetting, t: Translate): string {
  switch (setting) {
    case "fps":
      return t("FPS");
    case "graphics":
      return t("Quality");
    case "fastFlags":
      return t("FastFlags");
    case "memory":
      return t("Memory limit");
    case "cpu":
      return t("CPU");
    case "reconnect":
      return t("Auto reconnect");
  }
}

/** O valor como a linha mostra (de `fields`, que é o da conta ou o do grupo). */
export function describeSetting(
  setting: GroupSetting,
  fields: Record<string, string>,
  t: Translate,
  language?: string
): string {
  const v = (key: string) => (fields[key] ?? "").trim();
  switch (setting) {
    case "fps":
      return v(GD_FIELDS.maxFps);
    case "graphics": {
      const g = v(GD_FIELDS.graphics).toLowerCase();
      return g === "auto" || g === "automatic" ? t("Automatic") : g;
    }
    case "fastFlags":
      return v(GD_FIELDS.fastFlagsMode).toLowerCase() === "off" ? t("No FastFlags") : t("Custom FastFlags");
    case "memory": {
      const m = v(GD_FIELDS.memoryLimit);
      return m === "0" || m.toLowerCase() === "off" ? t("No limit") : formatMemoryMb(parseMemoryLimit(m) ?? 0, language);
    }
    case "cpu": {
      const cap = v(GD_FIELDS.cpuCap);
      const capNumber = Number(cap.replace(",", "."));
      if (cap && Number.isFinite(capNumber) && capNumber > 0) return t("Up to {{cores}} cores", { cores: cap });
      const p = v(GD_FIELDS.cpuPriority).toLowerCase();
      return p === "high" ? t("High") : p === "low" ? t("Low") : t("Normal");
    }
    case "reconnect":
      return v(GD_FIELDS.autoReconnect) === "true" ? t("On") : t("Off");
  }
}

/**
 * De onde vem cada ajuste desta conta (grátis, 05/12/2026): o valor dela, o
 * padrão do grupo ou o global. "Use group value" tira só o campo daquele
 * ajuste da conta, por `updateAccount` — o backend mantém cookie, senha e
 * histórico do que está guardado (`keep_credentials_from`).
 */
export function AccountGroupDefaultsSection({ account }: { account: Account }) {
  const t = useTr();
  const store = useStore();
  const [editing, setEditing] = useState(false);
  const defaults = defaultsForGroup(store.settings?.General?.[GROUP_DEFAULTS_KEY], account.Group);
  const fields = account.Fields ?? {};
  const group = groupLabel(account.Group, t);

  return (
    <SidebarSection title="Group defaults" collapseId="group-defaults">
      <p className="text-[12px] theme-muted mb-1.5">
        {t("Where each setting of this account comes from: its own value, the defaults of group {{group}}, or the global settings.", {
          group,
        })}
      </p>
      <ul className="flex flex-col gap-1" data-testid="account-group-defaults">
        {GROUP_SETTINGS.map((setting) => {
          const source = settingSource(setting, fields, defaults);
          const value =
            source === "account"
              ? describeSetting(setting, fields, t, i18n.language)
              : source === "group"
                ? describeSetting(setting, defaults, t, i18n.language)
                : t("Global");
          const sourceText =
            source === "account" ? t("This account") : source === "group" ? t("Group") : t("Global settings");
          return (
            <li key={setting} className="flex items-center gap-1.5 text-[12px]" data-setting={setting} data-source={source}>
              <span className="theme-muted text-[11px] w-24 shrink-0">{settingLabel(setting, t)}</span>
              <span className="flex-1 min-w-0 truncate text-[var(--panel-fg)]">{value}</span>
              <span className="theme-muted text-[11px] shrink-0">{sourceText}</span>
              {source === "account" && groupHas(setting, defaults) ? (
                <button
                  type="button"
                  className="acct-group-tool text-[11px] underline shrink-0"
                  onClick={() => void store.updateAccount({ ...account, Fields: fieldsWithoutOwn(account.Fields, setting) })}
                >
                  {t("Use group value")}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <button type="button" className="mt-1.5 text-[12px] underline theme-muted" onClick={() => setEditing(true)}>
        {t("Edit defaults of group {{group}}", { group })}
      </button>
      <GroupDefaultsDialog group={account.Group} open={editing} onClose={() => setEditing(false)} />
    </SidebarSection>
  );
}
