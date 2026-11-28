import { useTr } from "../i18n/text.ts";
import { Button } from "../components/ui/Button";
import { useFieldLayout } from "../components/ui/fieldLayout";
import type { ProFeatureCode } from "./catalog";
import { ProBadge } from "./ProBadge";
import { openUpgradeDialog } from "./upgradeDialogState";

/**
 * Uma opção PRO na build grátis, **no lugar dela** (regra B do dono,
 * 14/11/2026: a grátis nunca esconde uma opção PRO). O rótulo e a dica são os
 * da opção de verdade; o controle aparece desligado, com o selo e o caminho do
 * upgrade. Não lê nem grava nada: o nome da chave do INI não vem para cá (é
 * marcador do canário), e o que a pessoa já tinha gravado fica como está.
 *
 * `control`: `switch` (interruptor) ou `field` (campo de número/texto, vazio).
 */
export function ProLockedSetting({
  feature,
  label,
  description,
  control = "switch",
  suffix,
  testId,
}: {
  feature: ProFeatureCode;
  label: string;
  description?: string;
  control?: "switch" | "field";
  /** Unidade do campo (`MB`), como na opção de verdade. */
  suffix?: string;
  testId?: string;
}) {
  const t = useTr();
  const layout = useFieldLayout();
  const id = testId ?? `pro-locked-setting-${feature}`;
  const upgrade = (
    <Button size="sm" variant="tinted" onClick={() => openUpgradeDialog(feature)}>
      {t("Unlock with PRO")}
    </Button>
  );
  const shownControl =
    control === "switch" ? (
      <span
        role="switch"
        aria-checked={false}
        aria-disabled="true"
        aria-label={t(label)}
        data-on={false}
        className="ui-switch opacity-55"
      />
    ) : (
      <span className="inline-flex items-center gap-1.5 opacity-55">
        <input type="text" disabled aria-label={t(label)} value="" readOnly className="ui-field ui-field-sm ui-field-number" />
        {suffix ? <span className="set-row-unit">{t(suffix)}</span> : null}
      </span>
    );

  if (layout === "settings") {
    return (
      <div className="set-row" data-testid={id} data-pro-locked={feature}>
        <div className="set-row-text">
          <div className="set-row-label flex flex-wrap items-center gap-2">
            {t(label)}
            <ProBadge />
          </div>
          {description ? <div className="set-row-hint">{t(description)}</div> : null}
        </div>
        <div className="set-row-control">
          {upgrade}
          {shownControl}
        </div>
      </div>
    );
  }
  return (
    // Coluna estreita (card de duas colunas na Session): o texto tem no mínimo
    // ~15rem; sem espaço para ele e o botão lado a lado, o botão desce para a
    // linha de baixo em vez de espremer o texto em oito linhas (dono, 14/11/2026).
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 px-1 py-2" data-testid={id} data-pro-locked={feature}>
      <span className="flex min-w-0 flex-[1_1_15rem] items-start gap-3">
        <span className="mt-px flex shrink-0">{shownControl}</span>
        <span className="flex-1 min-w-0">
          <span className="ui-label flex flex-wrap items-center gap-2">
            {t(label)}
            <ProBadge />
          </span>
          {description ? <span className="ui-hint block">{t(description)}</span> : null}
        </span>
      </span>
      <span className="ms-auto shrink-0">{upgrade}</span>
    </div>
  );
}
