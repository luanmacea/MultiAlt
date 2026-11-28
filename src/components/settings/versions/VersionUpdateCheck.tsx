import { useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { useTr } from "../../../i18n/text";
import { Button } from "../../ui/Button";
import { shortHash, type VersionEntry } from "./versionsShared";

interface VersionCheck {
  versionId: string;
  current: string | null;
  outdated: boolean | null;
}

/**
 * Botão "Check for updates" de Settings › Versions (`versions_check_outdated`).
 * Nas duas builds (voltou a ser grátis em 12/11/2026).
 *
 * Entrega as duas peças (`button`, `results`) para quem chama montar a linha:
 * o botão fica na coluna de controles da linha "Installed versions", ao lado
 * do Manage, e o resultado embaixo dela.
 */
export function VersionUpdateCheck({
  installed,
  children,
}: {
  installed: VersionEntry[];
  children: (parts: { button: ReactNode; results: ReactNode }) => ReactNode;
}) {
  const t = useTr();
  const [checks, setChecks] = useState<VersionCheck[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);

  async function checkForUpdates() {
    setChecking(true);
    setCheckFailed(false);
    try {
      setChecks(await invoke<VersionCheck[]>("versions_check_outdated"));
    } catch {
      setChecks(null);
      setCheckFailed(true);
    } finally {
      setChecking(false);
    }
  }

  const button = (
    <Button size="sm" onClick={() => void checkForUpdates()} disabled={checking}>
      <RefreshCw size={14} strokeWidth={2} aria-hidden="true" className={checking ? "animate-spin" : undefined} />
      {checking ? t("Checking...") : t("Check for updates")}
    </Button>
  );

  const hasResults = checkFailed || checks !== null;
  const results = hasResults ? (
    <div className="space-y-2">
      {checkFailed && (
        <p role="status" className="text-[12.5px] font-medium text-[var(--status-launching-ink)]">
          {t("Couldn't reach Roblox to check. Try again in a moment.")}
        </p>
      )}
      {checks && installed.length === 0 && (
        <p className="max-w-[66ch] text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
          {t(
            "No versions installed from here, so nothing can be outdated. Launches use the current official Roblox build, which MultiAlt downloads on its own when it is missing."
          )}
        </p>
      )}
      {checks && installed.length > 0 && (
        <ul className="set-output space-y-1">
          {installed.map((v) => {
            const id = `${v.channel}:${v.versionHash}`;
            const check = checks.find((c) => c.versionId === id);
            const name = v.userLabel ?? `${v.channel} · ${v.displayVersion ?? shortHash(v.versionHash)}`;
            let status = t("Couldn't check");
            let tone = "text-[var(--ink-muted)]";
            if (check?.outdated === true) {
              status = t("Outdated. The current build is {{build}}.", { build: shortHash(check.current ?? "") });
              tone = "text-[var(--status-launching-ink)]";
            } else if (check?.outdated === false) {
              status = t("Up to date");
              tone = "text-[var(--status-ingame-ink)]";
            }
            return (
              <li key={id} className="flex flex-wrap items-baseline justify-between gap-x-3 text-[12.5px]">
                <span className="min-w-0 font-medium text-[var(--ink)]">{name}</span>
                <span className={`font-medium ${tone}`}>{status}</span>
              </li>
            );
          })}
        </ul>
      )}
      {checks && checks.some((c) => c.outdated === true) && (
        <p className="max-w-[66ch] text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
          {t(
            "Install the current build in Manage installed versions and make it the default. Launching an outdated version asks first."
          )}
        </p>
      )}
    </div>
  ) : null;

  return <>{children({ button, results })}</>;
}
