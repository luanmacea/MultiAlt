import { ArrowRight, RotateCcw, Wand2 } from "lucide-react";
import type { UseSettingsReturn } from "../../hooks/useSettings";
import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { FAST_FLAG_CONTROLS } from "../../utils/fastFlagPresets";
import { Button } from "../ui/Button";
import { Toggle } from "../ui/Toggle";
import { FastFlagPresetTiles } from "./optimization/FastFlagPresetTiles";
import { FastFlagControlRow, pickFastFlagControl } from "./optimization/OptimizationProfiles";
import { generalKey, optimizationKey } from "./optimization/profileKeys";
import { SettingRow, SettingsPane } from "./settingsLayout";
import { SettingsGroup } from "./SettingsGroup";
import { ShareSettingsRow } from "./share/ShareSettingsRow";

/** A Home mexe só no perfil de todo launch. */
const PROFILE = "Normal" as const;

/**
 * Settings › Home (itens 4, 5 e 13 do lote de referência,
 * 06/12/2026): a tela em que a página abre, com o essencial.
 *
 * - Começar de uma boa configuração: o assistente (Easy setup), os padrões
 *   prontos de FastFlags (que já mostram a prévia e pedem confirmação) e o
 *   reset ao padrão (o mesmo diálogo do botão do topo).
 * - Desempenho com FastFlags: as mesmas escolhas da seção Performance, no
 *   perfil Normal e nas mesmas chaves `Optimization.*` — nada novo é gravado.
 * - Compartilhar as configurações por código.
 *
 * Lista plana como o resto da página (DESIGN.md): nada de caixas nem números
 * grandes; os padrões prontos aparecem como já aparecem em Performance.
 */
export function HomeTab({ s, onRequestReset }: { s: UseSettingsReturn; onRequestReset?: () => void }) {
  const t = useTr();
  const store = useStore();
  const fastFlagsOn = s.getBool("Optimization", optimizationKey(PROFILE, "EnableFastFlags"));
  const fastFlagsJson = s.get("Optimization", optimizationKey(PROFILE, "FastFlagsJson"));
  // Com um ClientAppSettings.json próprio o perfil não grava FastFlags (como em Performance).
  const hasCustomFile = s.get("General", generalKey(PROFILE, "CustomClientSettings")).trim() !== "";

  return (
    <SettingsPane>
      <SettingsGroup
        id="home-defaults"
        title={t("Start from a good setup")}
        description={t("Most people only need what is on this page. Everything else stays in the sections on the left.")}
      >
        <SettingRow
          label={t("Easy setup")}
          description={t("Answers a few questions about your PC and shows what it would change before changing anything.")}
          control={
            <Button size="sm" variant="tinted" onClick={() => store.setActivePage("easySetup")}>
              <Wand2 size={13} strokeWidth={2.2} aria-hidden="true" />
              {t("Open Easy setup")}
            </Button>
          }
        />
        <SettingRow
          label={t("Ready-made profiles")}
          description={t(
            "Click + to add one to every launch. You see each FastFlag that changes before anything is saved."
          )}
          below={
            <FastFlagPresetTiles
              s={s}
              profile={PROFILE}
              fastFlagsJson={fastFlagsJson}
              fastFlagsEnabled={fastFlagsOn}
              disabled={hasCustomFile}
            />
          }
        />
        <SettingRow
          label={t("Back to the defaults")}
          description={t("Puts the options of every section back to how MultiAlt comes. You can undo it right after.")}
          control={
            <Button size="sm" variant="secondary" onClick={() => onRequestReset?.()} disabled={!onRequestReset}>
              <RotateCcw size={13} strokeWidth={2.2} aria-hidden="true" />
              {t("Reset to default")}
            </Button>
          }
        />
      </SettingsGroup>

      <SettingsGroup
        id="home-performance"
        title={t("Performance (FastFlags)")}
        description={t("Lighter graphics for every account. They take effect the next time an account opens.")}
      >
        <Toggle
          label="Use allowed FastFlags"
          description={
            hasCustomFile ? "With custom ClientSettings, this profile writes no FastFlags of its own" : "Only flags Roblox allows are kept"
          }
          disabled={hasCustomFile}
          checked={fastFlagsOn}
          onChange={(v) => s.setBool("Optimization", optimizationKey(PROFILE, "EnableFastFlags"), v)}
        />
        {FAST_FLAG_CONTROLS.map((control) => (
          <FastFlagControlRow
            key={control.id}
            control={control}
            json={fastFlagsJson}
            onPick={(optionId) => pickFastFlagControl(s, PROFILE, fastFlagsJson, control, optionId)}
          />
        ))}
        <SettingRow
          label={t("More performance options")}
          description={t("FPS, volume, Windows process rules, memory and CPU limits, and each Auto Rejoin profile.")}
          control={
            <Button size="sm" variant="ghost" onClick={() => store.openSettingsSection("performance")}>
              {t("Open Performance")}
              <ArrowRight size={13} strokeWidth={2} aria-hidden="true" />
            </Button>
          }
        />
      </SettingsGroup>

      <SettingsGroup id="home-share" title={t("Share settings")}>
        <ShareSettingsRow onApplied={() => void s.load()} />
      </SettingsGroup>
    </SettingsPane>
  );
}
