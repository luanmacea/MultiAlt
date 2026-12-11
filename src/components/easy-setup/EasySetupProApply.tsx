import { useTr } from "../../i18n/text";
import type { ReactNode } from "react";
import { useStore } from "../../store";
import type { SetupPlan } from "../../utils/easySetup";
import type { SetupChange } from "./setupChanges";
import { fastFlagChanges, fastFlagPresetsFor, mergeFastFlags } from "./easySetupMax";
import type { FastFlagPreset } from "../../utils/fastFlagPresetFlags";
import { optimizationKey } from "../settings/optimization/profileKeys";
import type { EasySetupApply } from "./useEasySetupApply";
import { EasySetupOneClick } from "./EasySetupOneClick";

/**
 * A otimização de um clique (`EasySetupOneClick`, grátis desde 05/12/2026) com
 * o que era o "Find my maximum" (grátis desde 07/12/2026, decisão do dono): com
 * a eficiência extrema, a linha do FPS diz para que serve 1 FPS e entra a
 * prioridade de CPU das alts; com "Also apply performance FastFlags", uma linha
 * por controle simples que muda (textura, anti-aliasing...). Os padrões de
 * FastFlags moram no app (utils/fastFlagPresetFlags.ts). A linha das janelas em
 * segundo plano continua PRO (`background_windows`, no `EasySetupOneClick`).
 */
export function EasySetupProApply({
  plan,
  mainUserId,
  mainName,
  applier,
  status,
  fastFlags = false,
}: {
  /** "Also apply performance FastFlags" marcado no plano. */
  fastFlags?: boolean;
  status: ReactNode;
  plan: SetupPlan;
  mainUserId: number | null;
  mainName: string | null;
  applier: EasySetupApply;
}) {
  const t = useTr();
  const store = useStore();
  const currentFastFlags = store.settings?.Optimization?.[optimizationKey("Normal", "FastFlagsJson")] ?? "";
  const presets: FastFlagPreset[] = fastFlags ? fastFlagPresetsFor(plan) : [];

  return (
    <EasySetupOneClick
      plan={plan}
      mainUserId={mainUserId}
      mainName={mainName}
      applier={applier}
      status={status}
      fastFlags={presets}
      extendRows={(rows) => {
        const out = extremeRows(rows, plan, t);
        return presets.length > 0 ? [...out, ...fastFlagRows(currentFastFlags, presets, plan, t, mainName)] : out;
      }}
    />
  );
}

type Translate = ReturnType<typeof useTr>;

/** Eficiência extrema: para que serve 1 FPS, e a CPU das alts. */
function extremeRows(rows: SetupChange[], plan: SetupPlan, t: Translate): SetupChange[] {
  if (plan.cpu.alts === "normal") return rows;
  const out = rows.map((row) =>
    row.id === "fps"
      ? { ...row, why: t("A window drawing one frame a second uses about 20 times less processor than Roblox's defaults. Memory stays about the same. Fine for an alt standing still, not for playing.") }
      : row
  );
  out.push({
    id: "cpuAlts",
    title: t("CPU priority of the alts"),
    value: t("Low"),
    why: t("When the PC runs out of CPU, the alts give it up first. With CPU to spare they run normally. Never a hard limit."),
  });
  return out;
}

/** "Also apply performance FastFlags": uma linha por controle que muda, nas palavras da tela de Settings. */
function fastFlagRows(
  currentJson: string,
  presets: readonly FastFlagPreset[],
  plan: SetupPlan,
  t: Translate,
  mainName: string | null
): SetupChange[] {
  const after = mergeFastFlags(currentJson, presets);
  return fastFlagChanges(currentJson, after).map(({ control, optionLabel }) => ({
    id: `fastFlag-${control.id}`,
    title: t("FastFlag: {{name}}", { name: t(control.label) }),
    value: t(optionLabel),
    why: plan.main
      ? t("{{text}} {{name}} is left out.", { text: t(control.description), name: mainName ?? t("your main account") })
      : t(control.description),
  }));
}
