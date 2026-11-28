import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { Lock } from "lucide-react";
import { useTr } from "../../i18n/text";
import { ProBadge } from "../../pro/ProBadge";
import { openUpgradeDialog } from "../../pro/upgradeDialogState";
import { Button } from "../ui/Button";
import { EMPTY_USAGE_SUMMARY, formatWindowHours, type UsageSummary } from "../../utils/usageData";

/**
 * Easy setup › Usage report na build grátis (docs/features/usage-report.md):
 * a aba aparece, travada com o selo PRO, e diz quanto já foi medido neste PC
 * ("12 h recorded, ready for PRO"), para quem comprar já ter dados. Nada do
 * relatório vem aqui: só o resumo (`get_usage_summary`, grátis).
 */
export function UsageReportLocked() {
  const t = useTr();
  const lang = useTranslation().i18n.language;
  const [summary, setSummary] = useState<UsageSummary | null>(null);

  useEffect(() => {
    let disposed = false;
    invoke<UsageSummary>("get_usage_summary")
      .then((value) => {
        if (!disposed) setSummary(value ?? EMPTY_USAGE_SUMMARY);
      })
      .catch(() => {
        if (!disposed) setSummary(EMPTY_USAGE_SUMMARY);
      });
    return () => {
      disposed = true;
    };
  }, []);

  const recorded = summary !== null && summary.samples > 0;
  return (
    <section className="es-card es-usage-locked" data-testid="usage-report-locked" data-pro-locked="usage_report" aria-labelledby="es-usage-locked-title">
      <div className="es-usage-locked-icon" aria-hidden="true">
        <Lock size={18} strokeWidth={1.8} />
      </div>
      <h2 id="es-usage-locked-title" className="es-card-title es-usage-locked-title">
        {t("Usage report")}
        <ProBadge feature="usage_report" />
      </h2>
      <p className="es-field-hint">
        {t("See what your settings really cost on this PC: memory, reserve, processor and video per window, by setting and by game, and what changed when you changed a setting. Easy setup then plans with these numbers.")}
      </p>
      {summary === null ? null : recorded ? (
        <p className="es-usage-locked-stored" data-testid="usage-report-stored">
          {t("{{hours}} recorded, ready for PRO.", { hours: formatWindowHours(summary.windowHours, lang) })}
        </p>
      ) : (
        <p className="es-field-hint" data-testid="usage-report-stored">
          {summary.enabled
            ? t("Recording is on. Play for a while and the hours show up here.")
            : t("Turn on “Record usage of Roblox windows” in Settings › Privacy & security to start measuring. It's free and stays on this PC.")}
        </p>
      )}
      <div className="es-plan-foot">
        <Button variant="tinted" size="sm" onClick={() => openUpgradeDialog("usage_report")} data-testid="usage-report-upgrade">
          {t("Unlock with PRO")}
        </Button>
      </div>
    </section>
  );
}
