import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTr } from "../../../i18n/text";
import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { Button } from "../../ui/Button";
import { NumberField } from "../../ui/NumberField";
import { SettingsGroup } from "../SettingsGroup";
import { SettingRow } from "../settingsLayout";

interface StuckProcess {
  pid: number;
  ageSecs: number;
}

interface StuckCloseReport {
  closed: number;
  skipped: number;
  refused: string | null;
}

/**
 * Processos presos do Roblox (commands/cleanup.rs): um `RobloxPlayerBeta.exe`
 * sem a janela do jogo há mais de 150 s, fora do rastreador e fora dos
 * clientes abertos pelo site. Lista no "Find", fecha só no "Close" (nunca
 * durante um launch). O intervalo automático nasce em 0 (desligado).
 */
export function StuckProcesses({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const [found, setFound] = useState<StuckProcess[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function find() {
    setBusy(true);
    setMessage(null);
    try {
      setFound(await invoke<StuckProcess[]>("find_stuck_processes"));
    } catch {
      setFound(null);
      setMessage(t("Couldn't read the running processes."));
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    setBusy(true);
    try {
      const report = await invoke<StuckCloseReport>("close_stuck_processes");
      if (report.refused) {
        setMessage(t(report.refused));
      } else {
        setMessage(t("Closed {{count}}.", { count: report.closed }));
        setFound(await invoke<StuckProcess[]>("find_stuck_processes"));
      }
    } catch {
      setMessage(t("Couldn't close them. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  }

  const count = found?.length ?? 0;
  return (
    <SettingsGroup id="checks-stuck" title={t("Stuck Roblox processes")}>
      <SettingRow
        label={t("Find stuck processes")}
        description={t(
          "A Roblox process with no game window for over 150 seconds that no account owns. Clients of your accounts, clients opened from the website and the Roblox launcher are never touched."
        )}
        control={
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void find()} disabled={busy}>
              {t("Find")}
            </Button>
            {count > 0 && (
              <Button size="sm" variant="danger" onClick={() => void close()} disabled={busy}>
                {t("Close {{count}}", { count })}
              </Button>
            )}
          </div>
        }
        below={
          found !== null || message ? (
            <p role="status" className="text-[12.5px] text-[var(--ink-muted)]">
              {message ??
                (count === 0
                  ? t("No stuck processes.")
                  : t("{{count}} stuck, the oldest for {{minutes}} min.", {
                      count,
                      minutes: Math.floor(Math.max(...found!.map((p) => p.ageSecs)) / 60),
                    }))}
            </p>
          ) : undefined
        }
      />
      <NumberField
        label="Close stuck processes on their own every"
        description="0 = off. Never while a launch is running."
        min={0}
        max={240}
        suffix="min"
        value={s.getNumber("General", "StuckProcessCleanupMinutes", 0)}
        onChange={(v) => s.setNumber("General", "StuckProcessCleanupMinutes", Math.max(0, Math.min(240, Math.round(v))))}
      />
    </SettingsGroup>
  );
}
