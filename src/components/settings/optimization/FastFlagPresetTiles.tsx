import { Check, Plus } from "lucide-react";
import type { UseSettingsReturn } from "../../../hooks/useSettings";
import { useTr } from "../../../i18n/text";
import { Button } from "../../ui/Button";
import { FAST_FLAG_PRESET_CARDS } from "../../../utils/fastFlagPresets";
import { FAST_FLAG_PRESETS, addPresetToJson, presetIsApplied, type FastFlagPreset } from "../../../utils/fastFlagPresetFlags";
import { previewChanges } from "../../../utils/changePreview";
import { useConfirmChanges } from "../../dialogs/ConfirmChangesDialog";
import { optimizationKey, type OptimizationProfileId } from "./profileKeys";

/** As escritas do "+" de um padrão neste perfil: o JSON junto e as FastFlags ligadas. */
export function presetWrites(profile: OptimizationProfileId, fastFlagsJson: string, preset: Pick<FastFlagPreset, "flags">) {
  return [
    { section: "Optimization", key: optimizationKey(profile, "EnableFastFlags"), value: "true" },
    { section: "Optimization", key: optimizationKey(profile, "FastFlagsJson"), value: addPresetToJson(fastFlagsJson, preset) },
  ];
}

/**
 * Os padrões prontos de FastFlags (Settings › Optimization › Graphics): nome,
 * descrição e o "+" de cada um, que junta as chaves ao JSON deste perfil e liga
 * as FastFlags (pedido do dono, 28/10/2026). Grátis nas duas builds desde
 * 05/12/2026 (foi PRO de 14/11 a 05/12/2026); as chaves moram no app
 * (utils/fastFlagPresetFlags.ts).
 *
 * Antes de gravar, a prévia de cada FastFlag que muda, valor antigo → novo
 * (`ConfirmChangesDialog`): só o "Apply" grava, o "Cancel" não muda nada.
 */
export function FastFlagPresetTiles({
  s,
  profile,
  fastFlagsJson,
  fastFlagsEnabled,
  disabled,
}: {
  s: UseSettingsReturn;
  profile: OptimizationProfileId;
  fastFlagsJson: string;
  fastFlagsEnabled: boolean;
  disabled: boolean;
}) {
  const t = useTr();
  const confirm = useConfirmChanges();

  async function add(preset: FastFlagPreset) {
    const writes = presetWrites(profile, fastFlagsJson, preset);
    const current = {
      Optimization: {
        [optimizationKey(profile, "EnableFastFlags")]: fastFlagsEnabled ? "true" : "false",
        [optimizationKey(profile, "FastFlagsJson")]: fastFlagsJson,
      },
    };
    const changes = previewChanges(current, [], writes);
    const ok = await confirm.ask({
      title: t("Add {{name}} to this profile?", { name: t(preset.name) }),
      intro: t("These FastFlags change. They take effect the next time an account opens."),
      confirmLabel: t("Add"),
      changes,
    });
    if (!ok) return;
    for (const write of writes) s.set(write.section, write.key, write.value);
  }

  return (
    <>
      <div className="set-tiles">
        {FAST_FLAG_PRESET_CARDS.map((card) => {
          const preset = FAST_FLAG_PRESETS.find((p) => p.id === card.id) ?? null;
          const applied = preset !== null && fastFlagsEnabled && presetIsApplied(fastFlagsJson, preset);
          return (
            <div key={card.id} data-testid={`fastflag-preset-${card.id}`} className="set-tile">
              <div className="set-tile-head">
                <span className="set-tile-title">{t(card.name)}</span>
                <Button
                  size="sm"
                  iconOnly
                  data-testid={`fastflag-preset-add-${card.id}`}
                  variant={applied ? "success" : "secondary"}
                  disabled={disabled || applied || preset === null}
                  aria-label={`${t("Add")} ${t(card.name)}`}
                  title={applied ? t("Already in this profile") : t("Add to this profile")}
                  onClick={() => {
                    if (preset) void add(preset);
                  }}
                >
                  {applied ? <Check size={14} strokeWidth={2.4} /> : <Plus size={14} strokeWidth={2.4} />}
                </Button>
              </div>
              <p className="set-tile-hint">{t(card.description)}</p>
            </div>
          );
        })}
      </div>
      {confirm.dialog}
    </>
  );
}
