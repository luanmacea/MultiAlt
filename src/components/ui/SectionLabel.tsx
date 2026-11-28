import type { ReactNode } from "react";
import { useTr } from "../../i18n/text";
import { ProBadge } from "../../pro/ProBadge";
import type { ProFeatureCode } from "../../pro/catalog";
import { useFieldLayout } from "./fieldLayout";

/**
 * Título de um bloco de controles. Compacto (legenda em caixa alta) nos
 * diálogos; na página Settings vira o cabeçalho da seção, com dica e aparte.
 */
export function SectionLabel({
  children,
  description,
  aside,
  proFeature,
}: {
  children: string;
  description?: string;
  aside?: ReactNode;
  proFeature?: ProFeatureCode;
}) {
  const t = useTr();
  const layout = useFieldLayout();
  const badge = proFeature ? <ProBadge feature={proFeature} className="shrink-0" /> : null;

  if (layout === "settings") {
    return (
      <>
        <h3 className="set-heading">
          <span className="set-heading-text">{t(children)}</span>
          {badge}
          {aside && <span className="set-heading-aside">{aside}</span>}
        </h3>
        {description && <p className="set-heading-hint">{t(description)}</p>}
      </>
    );
  }

  return (
    <div className="mb-1.5 mt-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
      <span>{t(children)}</span>
      {badge}
    </div>
  );
}
