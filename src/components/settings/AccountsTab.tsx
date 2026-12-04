import { invoke } from "@tauri-apps/api/core";
import { useState, useEffect } from "react";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { Divider } from "../ui/Divider";
import { NumberField } from "../ui/NumberField";
import { SectionLabel } from "../ui/SectionLabel";
import { TextField } from "../ui/TextField";
import { Toggle } from "../ui/Toggle";
import { SettingsPane } from "./settingsLayout";
import { ActionCard } from "./settingsParts";
import { type UseSettingsReturn } from "../../hooks/useSettings";

const PRESENCE_MINUTES_MAX = 9999;
const PRESENCE_MINUTES_DEFAULT = 5;
// Conferir as sessões sozinho (commands/session_watch.rs, as duas builds desde 03/12/2026): mesmos limites do backend.
const SESSION_WATCH_MINUTES_MIN = 15;
const SESSION_WATCH_MINUTES_MAX = 1440;
const SESSION_WATCH_MINUTES_DEFAULT = 60;

/** Placeholder do campo do navegador próprio (caminho típico do Chrome no Windows). */
const BROWSER_PATH_EXAMPLE = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

/**
 * Settings › Accounts: a lista de contas (o que mostrar e quando atualizar) e
 * o navegador dos logins (perfil, sinais de automação, binário próprio e o
 * navegador embutido que o app baixa).
 */
export function AccountsTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  // `undefined`: a primeira pergunta ainda não voltou; `null`: ela falhou.
  const [browserReady, setBrowserReady] = useState<boolean | null | undefined>(undefined);

  const activeDownload = store.browserDownload?.active ? store.browserDownload : null;
  const failedDownload = store.browserDownload?.stage === "error" ? store.browserDownload : null;
  const downloading = activeDownload !== null;

  // Pergunta ao abrir e de novo quando um download termina.
  useEffect(() => {
    if (downloading) return;
    let alive = true;
    invoke<boolean>("is_browser_ready")
      .then((ready) => {
        if (alive) setBrowserReady(typeof ready === "boolean" ? ready : null);
      })
      .catch(() => {
        if (alive) setBrowserReady(null);
      });
    return () => {
      alive = false;
    };
  }, [downloading]);

  async function downloadBrowser() {
    const done = await store.ensureBrowserDownload(browserReady === true);
    if (done) setBrowserReady(true);
  }

  const failed = failedDownload !== null;
  const actionLabel = downloading
    ? t("Downloading...")
    : failed
      ? t("Retry Download")
      : browserReady === undefined
        ? t("Checking...")
        : browserReady === true
          ? t("Reinstall")
          : t("Download");

  const browserNote = browserReady === true
    ? t("Chrome for Testing is ready and signs accounts in")
    : browserReady === false
      ? t("Not installed yet. It downloads automatically on the first browser login, or you can download it now")
      : t("Signs accounts in and opens the account browser");

  let progressText = "";
  if (activeDownload) {
    if (activeDownload.stage === "resolving") progressText = t("Reaching the download server...");
    else if (activeDownload.stage === "downloading" && activeDownload.percent !== null) {
      progressText = t("Getting the browser ({{percent}}%)", { percent: Math.round(activeDownload.percent) });
    } else progressText = t("Preparing browser...");
  }

  const progressBelow =
    activeDownload || failedDownload ? (
      <div className="space-y-1">
        {activeDownload ? (
          <>
            <div
              role="progressbar"
              aria-label={t("Bundled Browser")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={activeDownload.percent ?? undefined}
              className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hairline)]"
            >
              <div
                className="h-full rounded-full bg-[var(--accent-color)] transition-[width]"
                style={{ width: `${Math.min(100, Math.max(0, activeDownload.percent ?? 0))}%` }}
              />
            </div>
            <p className="set-row-hint">{progressText}</p>
          </>
        ) : null}
        {failedDownload?.error ? <p className="text-[12px] text-red-400">{failedDownload.error}</p> : null}
      </div>
    ) : null;

  return (
    <SettingsPane>
      <SectionLabel>Account list</SectionLabel>
      <Toggle
        label="Show Robux"
        description="Show the account's Robux balance in its side panel. Hidden names hide it too."
        checked={s.getBool("General", "ShowRobux")}
        onChange={(on) => s.setBool("General", "ShowRobux", on)}
      />
      <Toggle
        label="Show Presence"
        description="Shows in the list which accounts are online"
        checked={s.getBool("General", "ShowPresence")}
        onChange={(on) => s.setBool("General", "ShowPresence", on)}
      />
      <NumberField
        label="Presence Refresh"
        description="How often the online status of every account is re-checked. Needs Show Presence on, and never runs faster than every 30 seconds."
        suffix="min"
        min={1}
        max={PRESENCE_MINUTES_MAX}
        value={s.getNumber("General", "PresenceUpdateRate", PRESENCE_MINUTES_DEFAULT)}
        onChange={(n) =>
          s.setNumber("General", "PresenceUpdateRate", Math.min(PRESENCE_MINUTES_MAX, Math.max(1, Math.round(n))))
        }
      />
      <Toggle
        label="Check sessions on their own"
        description="Checks now and then whether each account is still signed in, without signing anyone out, and marks the ones that need to sign in again. Never delays a launch."
        checked={s.get("General", "AutoSessionCheck", "true") !== "false"}
        onChange={(on) => s.setBool("General", "AutoSessionCheck", on)}
      />
      <NumberField
        label="Session check interval"
        description="How often every account's session is checked. Needs Check sessions on their own on."
        suffix="min"
        min={SESSION_WATCH_MINUTES_MIN}
        max={SESSION_WATCH_MINUTES_MAX}
        value={s.getNumber("General", "AutoSessionCheckMinutes", SESSION_WATCH_MINUTES_DEFAULT)}
        onChange={(n) =>
          s.setNumber(
            "General",
            "AutoSessionCheckMinutes",
            Math.min(SESSION_WATCH_MINUTES_MAX, Math.max(SESSION_WATCH_MINUTES_MIN, Math.round(n))),
          )
        }
      />
      <Toggle
        label="Wrap long names"
        description="Long aliases and usernames show in full instead of being cut"
        checked={s.getBool("General", "WrapLongNames") === true}
        onChange={(on) => s.setBool("General", "WrapLongNames", on)}
      />
      <Toggle
        label="Hide the aging alert dots"
        description="No colored dot on accounts left unused for 20 days or more"
        checked={s.getBool("General", "DisableAgingAlert")}
        onChange={(on) => s.setBool("General", "DisableAgingAlert", on)}
      />
      <Toggle
        label="Skip loading pictures"
        description="Uses less memory: avatar thumbnails are not loaded"
        checked={s.getBool("General", "DisableImages")}
        onChange={(on) => s.setBool("General", "DisableImages", on)}
      />
      <Toggle
        label="Renew cookies on their own"
        description="Renews the cookies from time to time so they do not expire"
        checked={s.getBool("General", "AutoCookieRefresh")}
        onChange={(on) => s.setBool("General", "AutoCookieRefresh", on)}
      />

      <Divider />
      <SectionLabel>Login browser</SectionLabel>
      <Toggle
        label="Keep browser data between uses"
        description="Off by default: every login, account creation and account opened in the browser starts in a clean profile, and nothing is kept once the window closes. On, the browser keeps its profile so Roblox trusts this device more and asks for fewer captchas, but every account goes through the same profile."
        checked={s.getBool("Login", "PersistentProfile")}
        onChange={(on) => s.setBool("Login", "PersistentProfile", on)}
      />
      <Toggle
        label="Reduce automation signals"
        description="Hide browser automation flags Roblox can detect during login. Helps lower captcha prompts but is not a complete solution"
        checked={s.get("Login", "StealthMode", "true") !== "false"}
        onChange={(on) => s.setBool("Login", "StealthMode", on)}
      />
      <TextField
        label="Custom browser executable"
        description="Use your own Chrome, Edge or Chromium instead of the downloaded copy. Must be a file you picked yourself, not a folder — leave empty to use the downloaded browser."
        placeholder={BROWSER_PATH_EXAMPLE}
        value={s.get("Login", "ManualBinaryPath")}
        onChange={(value) => s.set("Login", "ManualBinaryPath", value)}
      />
      <ActionCard
        title={t("Bundled Browser")}
        description={browserNote}
        action={actionLabel}
        onAction={() => void downloadBrowser()}
        disabled={downloading || (browserReady === undefined && !failed)}
      >
        {progressBelow}
      </ActionCard>
    </SettingsPane>
  );
}
