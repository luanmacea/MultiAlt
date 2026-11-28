import { useState, useEffect, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ServerOff } from "lucide-react";
import { useStore } from "../../store";
import type { UseSettingsReturn } from "../../hooks/useSettings.ts";
import { useTr } from "../../i18n/text";
import { Toggle } from "../ui/Toggle.tsx";
import { NumberField } from "../ui/NumberField.tsx";
import { TextField } from "../ui/TextField.tsx";
import { Button } from "../ui/Button";
import { Divider } from "../ui/Divider.tsx";
import { SectionLabel } from "../ui/SectionLabel.tsx";
import { RestartBadge } from "../ui/RestartBadge";
import { SettingRow, SettingsCallout, SettingsPane } from "./settingsLayout";

interface WebServerStatus {
  running: boolean;
  port: number;
}

/** Below this the server answers 401 to every route that asks for it. */
const MIN_PASSWORD_LENGTH = 6;
const STATUS_POLL_MS = 3000;
/** What the password field drops while typing. */
const NOT_ALPHANUMERIC = /[^0-9a-zA-Z ]/g;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function WebServerTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const { addToast } = useStore();
  const [status, setStatus] = useState<WebServerStatus>({ running: false, port: 0 });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const unlocked = s.getBool("Developer", "DevMode") || s.getBool("Developer", "EnableWebServer");

  const refresh = useCallback(async () => {
    try {
      setStatus(await invoke<WebServerStatus>("get_web_server_status"));
    } catch {
      // The next poll tries again.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function toggleServer() {
    const starting = !status.running;
    setBusy(true);
    try {
      await invoke(starting ? "start_web_server" : "stop_web_server");
      setFailure(null);
    } catch (error) {
      console.error("web server", error);
      const message = starting
        ? t("Could not start the web server: {{error}}", { error: errorText(error) })
        : t("Could not stop the web server: {{error}}", { error: errorText(error) });
      setFailure(message);
      addToast(message, "error");
    }
    await new Promise((resolve) => window.setTimeout(resolve, 200));
    await refresh();
    setBusy(false);
  }

  if (!unlocked) {
    return (
      <SettingsPane>
        <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
          <ServerOff size={28} strokeWidth={1.6} aria-hidden="true" className="text-[var(--ink-muted)]" />
          <h3 className="text-[14px] font-semibold text-[var(--panel-fg)]">{t("Web Server is off")}</h3>
          <p className="max-w-[52ch] text-[12.5px] text-[var(--panel-muted)]">
            {t(
              "It serves a local HTTP API so external tools and scripts can list your accounts, read their cookies and launch them."
            )}
          </p>
          <p className="max-w-[52ch] text-[12.5px] text-[var(--panel-muted)]">
            {t("These settings unlock once the Web Server is turned on in the Developer tab.")}
          </p>
        </div>
      </SettingsPane>
    );
  }

  const password = s.get("WebServer", "Password");
  const actionLabel = status.running ? t("Stop") : t("Start");

  return (
    <SettingsPane>
      <SectionLabel>Server</SectionLabel>
      <SettingRow
        label={status.running ? t("Listening on port {{port}}", { port: status.port }) : t("Not running")}
        description={failure ? <span role="alert">{failure}</span> : undefined}
        control={
          <Button
            size="sm"
            variant={status.running ? "danger" : "success"}
            aria-label={actionLabel}
            disabled={busy}
            onClick={() => void toggleServer()}
          >
            {busy ? "..." : actionLabel}
          </Button>
        }
      />

      <Divider />
      <SectionLabel description="Each switch below opens part of the local HTTP API to anything that can reach the port.">
        Permissions
      </SectionLabel>
      <Toggle
        checked={s.getBool("WebServer", "EveryRequestRequiresPassword")}
        onChange={(v) => s.setBool("WebServer", "EveryRequestRequiresPassword", v)}
        label="Ask for the password on every request"
        description="Every endpoint except /Running refuses to answer without the password in the URL."
      />
      <Toggle
        checked={s.getBool("WebServer", "AllowGetCookie")}
        onChange={(v) => s.setBool("WebServer", "AllowGetCookie", v)}
        label="Allow GetCookie"
      />
      <SettingsCallout tone="amber">
        <p>
          {t(
            "Hands out the .ROBLOSECURITY cookie of any account: whoever reads it is logged into that Roblox account, with no password and no 2FA."
          )}
        </p>
        <p className="set-callout-sub">
          {t("Covers /GetCookie and GetAccountsJson with IncludeCookies=true; both always demand the web server password.")}
        </p>
      </SettingsCallout>
      <Toggle
        checked={s.getBool("WebServer", "AllowGetAccounts")}
        onChange={(v) => s.setBool("WebServer", "AllowGetAccounts", v)}
        label="Allow GetAccounts"
        description="Lists every account with username, user ID, alias, description, group and custom fields. Cookies are not included."
      />
      <Toggle
        checked={s.getBool("WebServer", "AllowLaunchAccount")}
        onChange={(v) => s.setBool("WebServer", "AllowLaunchAccount", v)}
        label="Allow LaunchAccount"
        description="Starts Roblox on any account and sends it into any place, server or after another player."
      />
      <Toggle
        checked={s.getBool("WebServer", "AllowAccountEditing")}
        onChange={(v) => s.setBool("WebServer", "AllowAccountEditing", v)}
        label="Let it edit accounts"
        description="Lets callers rewrite the alias, description and custom fields this app stores for an account."
      />
      {/* The same switch opens SetAvatar, BlockUser, UnblockUser and
          UnblockEveryone, which change the account on Roblox itself. */}
      <SettingsCallout tone="amber">
        <p>{t("It also changes the account on Roblox: its avatar, and who it blocks or unblocks.")}</p>
      </SettingsCallout>
      <Toggle
        checked={s.getBool("WebServer", "AllowExternalConnections")}
        onChange={(v) => s.setBool("WebServer", "AllowExternalConnections", v)}
        label={
          <>
            Let other devices connect
            <RestartBadge />
          </>
        }
        description="Binds the port to every network interface instead of localhost, so other machines can reach the API."
      />

      <Divider />
      <SectionLabel>Connection</SectionLabel>
      <TextField
        value={password}
        onChange={(v) => s.set("WebServer", "Password", v)}
        label="Password"
        placeholder="alphanumeric only"
        pattern={NOT_ALPHANUMERIC}
      />
      {password.length < MIN_PASSWORD_LENGTH && (
        <p role="status" className="set-heading-hint text-amber-400">
          {t("Too short: the server answers 401 to everything until it has 6 characters.")}
        </p>
      )}
      <NumberField
        value={s.getNumber("WebServer", "WebServerPort", 7963)}
        onChange={(v) => s.setNumber("WebServer", "WebServerPort", v)}
        label="Port"
        min={1}
        max={65535}
      />
    </SettingsPane>
  );
}
