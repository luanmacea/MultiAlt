import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import type { UseSettingsReturn } from "../../hooks/useSettings.ts";
import { useConfirm } from "../../hooks/usePrompt";
import { useTr } from "../../i18n/text";
import { Toggle } from "../ui/Toggle";
import { ActionCard } from "./settingsParts";
import { EMPTY_USAGE_SUMMARY, formatWindowHours, type UsageSummary } from "../../utils/usageData";

/** A chave do interruptor (seção `General`), lida também pelo backend (commands/usage_report.rs). */
export const RECORD_USAGE_KEY = "RecordUsage";

/**
 * Settings › Privacy & security, "Record usage of Roblox windows" (as duas
 * builds; docs/features/usage-report.md). Desligada por padrão. Fica aqui, e
 * não em Optimization, porque é **dado guardado sobre o uso da pessoa**: mora
 * ao lado das outras escolhas do que o app guarda e tem o "Delete
 * measurements" junto. Ligada, o backend lê as janelas que o app abriu a cada
 * ~30 s e guarda só neste PC; o relatório (Easy setup › Usage report) é PRO.
 */
export function UsageRecordingSetting({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const lang = useTranslation().i18n.language;
  const confirm = useConfirm();
  const [summary, setSummary] = useState<UsageSummary>(EMPTY_USAGE_SUMMARY);
  const enabled = s.getBool("General", RECORD_USAGE_KEY);

  useEffect(() => {
    let disposed = false;
    invoke<UsageSummary>("get_usage_summary")
      .then((value) => {
        if (!disposed && value) setSummary(value);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [enabled]);

  async function deleteMeasurements() {
    const ok = await confirm(t("Delete every usage measurement stored on this PC? This can't be undone."), true, {
      confirmLabel: t("Delete measurements"),
    });
    if (!ok) return;
    await invoke("clear_usage_data").catch(() => {});
    setSummary((prev) => ({ ...EMPTY_USAGE_SUMMARY, enabled: prev.enabled }));
  }

  return (
    <div data-testid="usage-recording">
      <Toggle
        checked={enabled}
        onChange={(v) => s.setBool("General", RECORD_USAGE_KEY, v)}
        label="Record usage of Roblox windows"
        description="Every 30 seconds, notes how much memory and processor each Roblox window MultiAlt opened uses, with its settings and game. Stays on this PC. Easy setup uses it to show what your settings really cost."
      />
      <ActionCard
        title={t("Delete measurements")}
        description={
          summary.samples > 0
            ? t("{{hours}} of Roblox windows recorded on this PC.", { hours: formatWindowHours(summary.windowHours, lang) })
            : t("Nothing recorded yet.")
        }
        action={t("Delete")}
        onAction={() => void deleteMeasurements()}
        disabled={summary.samples === 0}
      />
    </div>
  );
}
