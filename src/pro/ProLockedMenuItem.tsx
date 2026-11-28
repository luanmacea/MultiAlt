import type { ReactNode } from "react";
import type { ProFeatureCode } from "./catalog";
import { openUpgradeDialog } from "./upgradeDialogState";
import { ProBadge } from "./ProBadge";

/**
 * Item de menu de uma função PRO na build grátis: o mesmo ícone e o mesmo
 * rótulo do item de verdade, com o selo. Clicar fecha o menu e abre a janela
 * de upgrade — nada da função vem junto.
 */
export function ProLockedMenuItem({
  feature,
  icon,
  label,
  hint,
  onOpen,
  testId,
}: {
  feature: ProFeatureCode;
  icon: ReactNode;
  label: string;
  /** Segunda linha, igual à do item de verdade. */
  hint?: string;
  /** Fecha o menu antes de abrir o upgrade. */
  onOpen?: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId ?? `pro-locked-item-${feature}`}
      onClick={() => {
        onOpen?.();
        openUpgradeDialog(feature);
      }}
      className={`ui-menu-item${hint ? " items-start" : ""}`}
    >
      {icon}
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-1.5">
          <span className="truncate">{label}</span>
          <ProBadge className="shrink-0" />
        </span>
        {hint && <span className="ui-hint block">{hint}</span>}
      </span>
    </button>
  );
}
