import { enable as enableAutostart, disable as disableAutostart } from "@tauri-apps/plugin-autostart";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import type { UseSettingsReturn } from "../../hooks/useSettings.ts";
import { announceUiScale, useAppliedUiScale } from "../../hooks/useUiScale";
import i18n, { LANGUAGE_OPTIONS, normalizeLanguage } from "../../i18n";
import { announceAnnouncementsSetting } from "../../announcements";
import { useTr } from "../../i18n/text.ts";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedSetting } from "../../pro/ProLockedSetting";
import { useStore } from "../../store";
import { UI_SCALE_FIXED_MAX, UI_SCALE_FIXED_MIN, UI_SCALE_SETTINGS, clampUiScalePercent, normalizeUiScaleSetting } from "../../uiScale";
import { NumberField } from "../ui/NumberField";
import { NumericInput } from "../ui/NumericInput";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";
import { Toggle } from "../ui/Toggle";
import { DiscordPresenceSettings } from "./DiscordPresenceSettings";
type OverlaySettingsSection = any; const OverlaySettingsSection: any = undefined;
import { ExecutionOverlaySetting } from "./ExecutionOverlaySetting";
import { ThirdPartyNoticesDialog } from "./ThirdPartyNoticesDialog";
import { ActionCard, ElsewhereLink, isWindowsUserAgent } from "./settingsParts";
import { SettingRow, SettingsNote, SettingsPane } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";

const REGION_TEMPLATE = "<city>, <countryCode>";

/**
 * Settings › App: language, interface size, the app window, the overlay, the
 * recent lists, the walkthrough and the open-source licenses.
 */
export function AppTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  const [noticesOpen, setNoticesOpen] = useState(false);
  const appliedScale = useAppliedUiScale();

  const scaleSetting = normalizeUiScaleSetting(s.get("General", "InterfaceScale"));
  const effectivePercent =
    scaleSetting === "auto" ? Math.round((appliedScale ?? 1) * 100) : Number(scaleSetting);

  const scaleChoices: Array<{ value: string; label: string }> = UI_SCALE_SETTINGS.map((value) =>
    value === "auto"
      ? {
          value,
          label:
            scaleSetting === "auto" && appliedScale
              ? t("Automatic ({{percent}}%)", { percent: Math.round(appliedScale * 100) })
              : t("Automatic"),
        }
      : { value, label: `${value}%` }
  );
  if (!scaleChoices.some((c) => c.value === scaleSetting)) {
    scaleChoices.push({ value: scaleSetting, label: `${scaleSetting}%` });
  }

  function storeScale(next: string) {
    const normalized = normalizeUiScaleSetting(next);
    if (normalized === scaleSetting) return;
    s.set("General", "InterfaceScale", normalized);
    announceUiScale(normalized);
  }

  function changeLanguage(value: string) {
    const lang = normalizeLanguage(value);
    s.set("General", "Language", lang);
    void i18n.changeLanguage(lang);
  }

  return (
    <SettingsPane>
      <SettingsGroup id="app-language" title={t("Language and size")}>
      <SettingRow
        label={t("Language")}
        control={
          <Select
            ariaLabel="Language"
            value={normalizeLanguage(s.get("General", "Language", "en"))}
            {...{ options: LANGUAGE_OPTIONS }}
            onChange={changeLanguage}
          />
        }
      />
      <SettingRow
        label={t("Interface size")}
        description={t(
          "Automatic follows the screen: smaller on small screens, larger in big windows. Or type any size from 80% to 200%."
        )}
        control={
          <div className="flex items-center gap-2">
            <Select ariaLabel="Interface size" value={scaleSetting} options={scaleChoices} onChange={storeScale} />
            <NumericInput
              value={effectivePercent}
              onChange={() => undefined}
              onCommit={(typed) => {
                const percent = clampUiScalePercent(typed);
                if (percent !== effectivePercent) storeScale(String(percent));
              }}
              min={UI_SCALE_FIXED_MIN}
              max={UI_SCALE_FIXED_MAX}
              integer
              ariaLabel={t("Custom interface size (%)")}
              className="ui-field ui-field-sm ui-field-number w-full"
              containerClassName="relative w-[72px]"
            />
          </div>
        }
      />
      {IS_PRO_BUILD ? (
        <Toggle
          label="Show PRO tags"
          description="Shows the PRO tag next to the features your license unlocks. Tags on locked features always stay."
          checked={s.get("General", "ShowProTags", "true") !== "false"}
          onChange={(on) => s.setBool("General", "ShowProTags", on)}
        />
      ) : null}

      </SettingsGroup>
      <SettingsGroup id="app-window" title={t("Window")}>
      {isWindowsUserAgent() ? (
        <Toggle
          label="Theme Windows window navbar"
          description="Makes the top window navbar follow your active MultiAlt theme"
          checked={s.getBool("General", "ThemeWindowsNavbar")}
          onChange={(on) => s.setBool("General", "ThemeWindowsNavbar", on)}
        />
      ) : null}
      {/* Abrir com o Windows e a bandeja foram para Settings › Startup (06/12/2026). */}
      <ElsewhereLink
        title={t("Open with Windows and the tray")}
        description={t("Moved to Startup › On start.")}
        action={t("Open Startup")}
        onNavigate={() => store.openSettingsSection("startup")}
      />
      {/* commands/announcements.rs: desligada, o app nem pergunta se há avisos. */}
      <Toggle
        label="Show announcements"
        description="Shows a small banner with news from the MultiAlt team, like events and giveaways. Turn it off and the app stops checking for them."
        checked={s.get("General", "ShowAnnouncements", "true") !== "false"}
        onChange={(on) => {
          s.setBool("General", "ShowAnnouncements", on);
          announceAnnouncementsSetting(on);
        }}
      />

      </SettingsGroup>
      {IS_PRO_BUILD ? (
        <OverlaySettingsSection />
      ) : (
        <SettingsGroup id="app-overlay" title={t("Overlay")}>
          <ProLockedSetting
            feature="overlay"
            label="Overlay"
            description="A small always-on-top panel with AFK mode and your accounts, opened with a keyboard shortcut."
          />
          <ExecutionOverlaySetting />
        </SettingsGroup>
      )}

      {/* O acesso remoto tem página própria (barra lateral › Remote access) desde 06/12/2026.
          Aqui fica só o caminho até ela, nas duas builds (na grátis ela abre travada). */}
      <SettingsGroup id="app-phone-remote" title={t("Remote access")}>
        <SettingRow
          testId="settings-remote-access"
          proFeature="phone_remote"
          label={t("Remote access")}
          description={t("Control MultiAlt from a phone or another browser. It has its own page now.")}
          control={
            <button type="button" className="ui-btn ui-btn-sm ui-btn-secondary" onClick={() => store.setActivePage("remote")}>
              {t("Open Remote access")}
            </button>
          }
        />
      </SettingsGroup>

      <SettingsGroup id="app-recent" title={t("Recent games and servers")}>
      <NumberField
        label="Recent games to keep"
        description="How many games the Recent list keeps before the oldest one drops off."
        min={1}
        max={30}
        value={s.getNumber("General", "MaxRecentGames", 8)}
        onChange={(n) => s.setNumber("General", "MaxRecentGames", Math.min(30, Math.max(1, Math.round(n))))}
      />
      <NumberField
        label="Max Recent Servers"
        description="How many servers (Job IDs) the Recent list keeps before the oldest one drops off."
        min={1}
        max={50}
        value={s.getNumber("General", "MaxRecentJobs", 12)}
        onChange={(n) => s.setNumber("General", "MaxRecentJobs", Math.min(50, Math.max(1, Math.round(n))))}
      />
      <TextField
        label="Region Format"
        description="Tokens: <city>, <region>, <country>, <countryCode>, <ip>. Any other text is kept as typed."
        placeholder={REGION_TEMPLATE}
        value={s.get("General", "ServerRegionFormat", REGION_TEMPLATE)}
        onChange={(v) => s.set("General", "ServerRegionFormat", v)}
      />
      <SettingsNote>
        {t(
          'Example: "<city>, <countryCode>" shows as "Ashburn, US" in the server list. A template that fills in empty falls back to the raw IP.'
        )}
      </SettingsNote>

      </SettingsGroup>
      {/* Ticket 0051 (src-tauri/src/api/secure_dns.rs): provedor que bloqueia o
          Roblox pelo DNS. Vale na hora, sem reiniciar. */}
      <SettingsGroup id="app-network" title={t("Network")}>
      <Toggle
        checked={s.getBool("General", "SecureDns")}
        onChange={(on) => s.setBool("General", "SecureDns", on)}
        label="Use secure DNS"
        description="Looks up Roblox's addresses through Cloudflare or Google (DNS-over-HTTPS) instead of your internet provider. Turn it on when your provider blocks Roblox."
      />
      <SettingsNote>
        {t(
          "Covers MultiAlt and its login browser, not the Roblox game. For the game too, turn on encrypted DNS in Windows: Settings › Network & internet › your connection › DNS server assignment."
        )}
      </SettingsNote>

      </SettingsGroup>
      <DiscordPresenceSettings s={s} />

      <SettingsGroup id="app-help" title={t("Help")}>
      <ActionCard
        title={t("First-Time Walkthrough")}
        description={t("Play the setup tour again: launching and staying safe")}
        action={t("Open Walkthrough")}
        onAction={() => store.openFirstRunWalkthroughFromSettings()}
      />
      <ActionCard
        title={t("Open-source licenses")}
        description={t("The licenses of the open-source components included in MultiAlt")}
        action={t("View licenses")}
        onAction={() => setNoticesOpen(true)}
      />
      <ThirdPartyNoticesDialog open={noticesOpen} onClose={() => setNoticesOpen(false)} />

      {/* uninstall/app.rs: abre a tela de desinstalação e fecha o app
          (docs/features/uninstall.md). Só no Windows: é o MSI que sai. */}
      </SettingsGroup>
      {isWindowsUserAgent() ? (
        <SettingsGroup id="app-uninstall" title={t("Uninstall")}>
          <ActionCard
            title={t("Uninstall MultiAlt")}
            description={t(
              "Choose what to delete (nothing, only the accounts, or everything) and remove the program. MultiAlt closes first; Roblox stays open."
            )}
            action={t("Uninstall MultiAlt…")}
            onAction={() => void invoke("start_uninstall").catch(() => undefined)}
          />
        </SettingsGroup>
      ) : null}
    </SettingsPane>
  );
}

/**
 * Abrir com o Windows e a bandeja: moram em Settings › Startup › On start desde
 * 06/12/2026 (eram o grupo Window daqui). Mesmas chaves do INI.
 */
export function OnStartRows({ s }: { s: UseSettingsReturn }) {
  function changeStartup(on: boolean) {
    s.setBool("General", "StartOnPCStartup", on);
    void (on ? enableAutostart() : disableAutostart()).catch(() => undefined);
  }
  return (
    <>
      <Toggle label="Open when Windows starts" checked={s.getBool("General", "StartOnPCStartup")} onChange={changeStartup} />
      <Toggle
        label="Minimize to the tray"
        description="The close button sends the app to the tray instead of quitting"
        checked={s.getBool("General", "MinimizeToTray")}
        onChange={(on) => s.setBool("General", "MinimizeToTray", on)}
      />
    </>
  );
}
