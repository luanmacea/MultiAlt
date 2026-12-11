import { useTr } from "../../i18n/text";
import { useEffect, type ReactNode } from "react";
import { IS_PRO_BUILD } from "../../pro/edition";
import { reloadLicenseStatus, useLicenseWatch } from "../../pro/licenseWatch";
import { useStore } from "../../store";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/Button";
import type { SetupPlan } from "../../utils/easySetup";
import { previewChanges } from "../../utils/changePreview";
import type { FastFlagPreset } from "../../utils/fastFlagPresetFlags";
import { useConfirmChanges } from "../dialogs/ConfirmChangesDialog";
import { ChangeList } from "./ChangeList";
import { multiAltFreeChanges, proChanges, type SetupChange } from "./setupChanges";
import { oneClickSetupWrites } from "./oneClickSetupWrites";
import { optimizationKey } from "../settings/optimization/profileKeys";
import { ACCOUNT_OVERRIDE_FIELDS } from "../../types";
import type { EasySetupApply } from "./useEasySetupApply";

/**
 * A otimização de um clique do Easy setup (grátis nas duas builds desde
 * 05/12/2026; foi PRO): a lista inteira do que o MultiAlt muda — frame rate,
 * gráficos, teto de memória, prioridade de CPU, a conta principal fora dos
 * cortes — e o "Apply optimizations". O Desfazer é da página.
 *
 * Antes de gravar, a prévia de cada mudança, valor antigo → novo
 * (`ConfirmChangesDialog`, dono, 05/12/2026): nada é gravado antes do "Apply"
 * da prévia, e o "Cancel" não muda nada.
 *
 * O PRO (`EasySetupProApply`) usa este mesmo componente e só acrescenta o que
 * continua dele, do "Find my maximum": as linhas da eficiência extrema e das
 * FastFlags de desempenho (`extendRows`, `fastFlags`) e a conferência da
 * licença (`beforeApply`).
 */
export function EasySetupOneClick({
  plan,
  mainUserId,
  mainName,
  applier,
  status,
  extendRows,
  fastFlags = null,
  beforeApply,
  notes,
}: {
  plan: SetupPlan;
  mainUserId: number | null;
  mainName: string | null;
  applier: EasySetupApply;
  /** O resultado do clique e o Desfazer, ao lado do botão (da página). */
  status: ReactNode;
  /** PRO: linhas a mais (eficiência extrema, FastFlags de desempenho). */
  extendRows?: (rows: SetupChange[]) => SetupChange[];
  /** PRO: os padrões de FastFlags que o plano aplica (vazio = nenhum). */
  fastFlags?: readonly FastFlagPreset[] | null;
  /** PRO: `false` = não aplica (ex.: abriu o upgrade). */
  beforeApply?: () => Promise<boolean>;
  /** Avisos a mais no rodapé. */
  notes?: ReactNode;
}) {
  const t = useTr();
  const lang = useTranslation().i18n.language;
  const store = useStore();
  const confirm = useConfirmChanges();
  const currentFastFlags = store.settings?.Optimization?.[optimizationKey("Normal", "FastFlagsJson")] ?? "";
  const mainAccount = mainUserId === null ? null : (store.accounts.find((a) => a.UserID === mainUserId) ?? null);
  const mainFastFlagsMode = mainAccount?.Fields?.[ACCOUNT_OVERRIDE_FIELDS.fastFlagsMode] ?? null;
  // "Free memory from the windows you're not using" (`FollowFocus`) é do
  // `background_windows`, que continua PRO: só com a licença valendo entra no
  // plano; sem ela a linha aparece travada, com o selo, e nada é gravado.
  const license = useLicenseWatch();
  useEffect(() => {
    if (IS_PRO_BUILD) void reloadLicenseStatus();
  }, []);
  const backgroundWindows = IS_PRO_BUILD && license?.state === "active";
  const baseRows = [...multiAltFreeChanges(plan, t), ...proChanges(plan, t, lang, mainName)].map((row) =>
    row.id === "freeBackground" ? { ...row, proFeature: "background_windows" as const, proLocked: !backgroundWindows } : row
  );
  const rows = extendRows ? extendRows(baseRows) : baseRows;
  // O ClientAppSettings próprio desliga o teto de FPS gerado (OptimizationProSections).
  const ownClientSettings = (store.settings?.General?.CustomClientSettings ?? "").trim() !== "";
  const missingMain = plan.main !== null && mainUserId === null;

  async function applyNow() {
    if (beforeApply && !(await beforeApply())) return;
    const presets = fastFlags ?? [];
    const writes = oneClickSetupWrites(plan, mainUserId, {
      fastFlags: presets.length > 0 ? { currentJson: currentFastFlags, presets } : null,
      mainFastFlagsMode,
      backgroundWindows,
    });
    const changes = previewChanges(store.settings, store.accounts, writes.settings, writes.fields);
    const ok = await confirm.ask({
      title: t("Review the changes"),
      intro: t("MultiAlt changes these settings. They take effect the next time each account opens. One click puts everything back."),
      confirmLabel: t("Apply optimizations"),
      changes,
    });
    if (!ok) return;
    await applier.apply(writes.settings, writes.fields);
  }

  return (
    <>
      <ChangeList
        testId="easy-setup-one-click"
        heading={t("What MultiAlt changes")}
        intro={t("Takes effect the next time each account opens. One click puts everything back.")}
        rows={rows}
        footer={
          <>
            <Button
              variant="tinted"
              size="lg"
              disabled={applier.busy || missingMain}
              data-testid="easy-setup-apply"
              onClick={() => void applyNow()}
            >
              {t("Apply optimizations")}
            </Button>
            {status}
            {missingMain ? <span className="es-foot-note">{t("Pick your main account above first.")}</span> : null}
            {notes}
            {ownClientSettings ? (
              <span className="es-foot-note es-foot-note-warn" data-testid="easy-setup-own-client-settings">
                {t("Your own ClientAppSettings file is set in Settings › Optimization, so the frame rate cap won't apply.")}
              </span>
            ) : null}
          </>
        }
      />
      {confirm.dialog}
    </>
  );
}
