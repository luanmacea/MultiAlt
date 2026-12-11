import { useState } from "react";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { Eye, Search } from "lucide-react";
import { useStore } from "../../store";
import type { UseSettingsReturn } from "../../hooks/useSettings.ts";
import { ENABLE_WEBSERVER } from "../../featureFlags";
import { useTr } from "../../i18n/text";
import { Toggle } from "../ui/Toggle";
import { Button } from "../ui/Button";
import { RestartBadge } from "../ui/RestartBadge";
import { SettingRow, SettingsOutput, SettingsPane } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";

/** What `diagnose_mutex_holder` reports about the Roblox singleton mutex. */
interface MutexDiagnosis {
  holder: "free" | "thisProcess" | "roblox" | "legacyRam";
  robloxPids: number[];
  legacyRamPids: number[];
  thisProcessHolds: boolean;
}

function describeHolder(d: MutexDiagnosis, t: ReturnType<typeof useTr>): string {
  switch (d.holder) {
    case "free":
      return t("Free (no process holds the mutex)");
    case "thisProcess":
      return t("This Account Manager (Multi-Roblox active)");
    case "roblox":
      return t("Running Roblox client(s): {{pids}}", { pids: d.robloxPids.join(", ") });
    case "legacyRam":
      return t("Legacy Roblox Account Manager: PID {{pids}}", { pids: d.legacyRamPids.join(", ") });
    default:
      return "";
  }
}

export function DeveloperTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const { openUpdatePreviewDialog } = useStore();
  const [diagnosis, setDiagnosis] = useState<MutexDiagnosis | null>(null);
  const [checking, setChecking] = useState(false);
  const [closing, setClosing] = useState(false);

  async function diagnose() {
    setChecking(true);
    try {
      setDiagnosis(await tauriInvoke<MutexDiagnosis>("diagnose_mutex_holder"));
    } catch {
      setDiagnosis(null);
    } finally {
      setChecking(false);
    }
  }

  async function closeLegacy() {
    setClosing(true);
    try {
      const closed = await tauriInvoke<number>("kill_legacy_ram_processes");
      if (closed > 0) await diagnose();
    } catch {
      // Nothing closed; the diagnosis on screen still holds.
    } finally {
      setClosing(false);
    }
  }

  const legacyPids = diagnosis?.legacyRamPids ?? [];

  return (
    <SettingsPane>
      <SettingsGroup id="developer-developer-mode" title={t("Developer mode")}>
      <Toggle
        checked={s.getBool("Developer", "DevMode")}
        onChange={(v) => s.setBool("Developer", "DevMode", v)}
        label="Turn on developer mode"
        description="Shows advanced tools: auth tickets, editable fields and raw links"
      />
      {ENABLE_WEBSERVER && (
        <Toggle
          checked={s.getBool("Developer", "EnableWebServer")}
          onChange={(v) => s.setBool("Developer", "EnableWebServer", v)}
          label={
            <>
              Turn on the Web Server
              <RestartBadge />
            </>
          }
          description="Runs a local HTTP API that outside tools and scripts can call"
        />
      )}
      <SettingRow
        label={t("Update Modal Preview")}
        description={t("Opens a mocked release note so you can test markdown rendering")}
        control={
          <Button size="sm" onClick={() => openUpdatePreviewDialog()}>
            <Eye size={14} aria-hidden="true" />
            {t("Open Preview")}
          </Button>
        }
      />

      </SettingsGroup>
      <SettingsGroup id="developer-launch-diagnostics" title={t("Launch Diagnostics")}>
      <SettingRow
        label={t("Diagnose mutex holder")}
        description={t("Identify what is holding the Roblox singleton mutex if launches are being blocked")}
        control={
          <Button
            size="sm"
            aria-label={t("Diagnose mutex holder")}
            disabled={checking}
            onClick={() => void diagnose()}
          >
            <Search size={14} aria-hidden="true" />
            {checking ? t("Checking...") : t("Diagnose")}
          </Button>
        }
        below={
          diagnosis ? (
            <SettingsOutput>
              <p>{describeHolder(diagnosis, t)}</p>
              {legacyPids.length > 0 && (
                // Closing twice is harmless, so the button stays clickable; the
                // name stays the same while the text says it is working.
                <Button
                  size="sm"
                  variant="danger"
                  className="mt-2"
                  aria-label={t("Close legacy Account Manager")}
                  aria-busy={closing || undefined}
                  onClick={() => void closeLegacy()}
                >
                  {closing ? t("Closing...") : t("Close legacy Account Manager")}
                </Button>
              )}
            </SettingsOutput>
          ) : undefined
        }
      />
      </SettingsGroup>
    </SettingsPane>
  );
}
