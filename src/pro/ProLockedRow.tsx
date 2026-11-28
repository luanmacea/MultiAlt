import { useTr } from "../i18n/text";
import { proFeature, type ProFeatureCode } from "./catalog";
import { openUpgradeDialog } from "./upgradeDialogState";
import { ProBadge } from "./ProBadge";
import { useFieldLayout } from "../components/ui/fieldLayout";
import { Button } from "../components/ui/Button";

/**
 * O que a build grátis mostra no lugar de uma opção ou botão PRO dentro de uma
 * tela compartilhada: o nome e a descrição do catálogo, o selo e o caminho do
 * upgrade. Não tem nada da função de verdade.
 */
export function ProLockedRow({
  feature,
  testId,
  layout = "row",
}: {
  feature: ProFeatureCode;
  testId?: string;
  /**
   * `stacked`: nome, descrição e o botão um embaixo do outro — para colunas
   * estreitas como o painel da conta, onde o botão ao lado espremia o texto em
   * cinco linhas (dono, 13/11/2026).
   */
  layout?: "row" | "stacked";
}) {
  const t = useTr();
  const info = proFeature(feature);
  const fieldLayout = useFieldLayout();
  if (layout === "stacked") {
    return (
      <div data-testid={testId ?? `pro-locked-row-${feature}`} className="pro-locked-stacked">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold text-[var(--ink)]">
          {t(info.title)}
          <ProBadge />
        </div>
        <p className="mt-1 text-[12px] leading-[1.45] text-[var(--ink-muted)]">{t(info.description)}</p>
        <Button size="sm" variant="tinted" className="mt-2.5" onClick={() => openUpgradeDialog(feature)}>
          {t("Unlock with PRO")}
        </Button>
      </div>
    );
  }
  // Dentro da página Settings, a mesma linha das outras opções (texto à
  // esquerda, o botão na coluna de controles); fora dela, o desenho compacto.
  if (fieldLayout === "settings") {
    return (
      <div data-testid={testId ?? `pro-locked-row-${feature}`} className="set-row">
        <div className="set-row-text">
          <div className="set-row-label flex items-center gap-2">
            {t(info.title)}
            <ProBadge />
          </div>
          <div className="set-row-hint">{t(info.description)}</div>
        </div>
        <div className="set-row-control">
          <Button size="sm" variant="tinted" onClick={() => openUpgradeDialog(feature)}>
            {t("Unlock with PRO")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    // Sem ~15rem para o texto ao lado do botão, o botão desce (flex-wrap) em vez
    // de espremer a descrição numa coluna fina (dono, 14/11/2026).
    <div data-testid={testId ?? `pro-locked-row-${feature}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 px-1">
      <div className="min-w-0 flex-[1_1_15rem]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[var(--ink)]">
          {t(info.title)}
          <ProBadge />
        </div>
        <div className="mt-0.5 text-[12px] text-[var(--ink-muted)]">{t(info.description)}</div>
      </div>
      <Button size="sm" variant="tinted" className="ms-auto shrink-0" onClick={() => openUpgradeDialog(feature)}>
        {t("Unlock with PRO")}
      </Button>
    </div>
  );
}
