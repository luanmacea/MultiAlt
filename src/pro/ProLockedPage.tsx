import { Lock } from "lucide-react";
import { useTr } from "../i18n/text";
import { proFeature, type ProFeatureCode } from "./catalog";
import { openUpgradeDialog } from "./upgradeDialogState";
import { ProBadge } from "./ProBadge";

/**
 * O que a build grátis mostra no lugar de uma página PRO. Não tem nada da
 * função de verdade — só o nome, a descrição do catálogo e o caminho do
 * upgrade.
 */
export function ProLockedPage({ feature }: { feature: ProFeatureCode }) {
  const t = useTr();
  const info = proFeature(feature);
  return (
    <div data-testid={`pro-locked-${feature}`} className="flex h-full w-full items-center justify-center p-8">
      <div className="max-w-[420px] text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border theme-border bg-[var(--panel-soft)]">
          <Lock size={20} strokeWidth={1.8} aria-hidden="true" className="theme-muted" />
        </div>
        <h2 className="flex items-center justify-center gap-2 text-base font-semibold text-[var(--panel-fg)]">
          {t(info.title)}
          <ProBadge />
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed theme-muted">{t(info.description)}</p>
        <p className="mt-1 text-[12px] theme-muted">{t("This feature is part of MultiAlt PRO.")}</p>
        <button
          type="button"
          onClick={() => openUpgradeDialog(feature)}
          className="mt-5 rounded-lg bg-violet-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-violet-500 transition-colors"
        >
          {t("Unlock with PRO")}
        </button>
      </div>
    </div>
  );
}
