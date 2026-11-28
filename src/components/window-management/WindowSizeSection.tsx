import { useEffect, useMemo, useState } from "react";
import { useTr } from "../../i18n/text";
import { SectionLabel } from "../ui/SectionLabel";
import { NumberField } from "../ui/NumberField";
import { Toggle } from "../ui/Toggle";
import { IS_PRO_BUILD } from "../../pro/edition";
import { ProLockedSetting } from "../../pro/ProLockedSetting";
import { SettingsChip } from "../settings/settingsLayout";
import { generalKey, type OptimizationProfileId, type ProfileOption } from "../settings/optimization/profileKeys";
import type { SettingsAccess } from "./settingsAccess";

/**
 * "Size of each Roblox window" — veio de Settings › Optimization (página
 * Window management, 14/11/2026). As chaves são as mesmas de sempre:
 * `OverrideClientWindowSize`, `ClientWindowWidth/Height` e
 * `StartRobloxMinimized`, com o prefixo do perfil (`generalKey`).
 *
 * Perfis: com o Auto Rejoin ligado e main/alts separados (grátis, vieram do
 * projeto original), o tamanho é de cada perfil — o seletor aqui escolhe qual
 * se edita. "Best size for each
 * monitor" é **PRO** (`best_window_size`) e uma chave só para todos; na build
 * grátis a linha fica travada e um `GridAutoFit=true` gravado não desabilita
 * nada (o backend também o ignora sem a licença), mas continua gravado.
 */
export function WindowSizeSection({ s, isWindows }: { s: SettingsAccess; isWindows: boolean }) {
  const t = useTr();
  const bottingEnabled = s.get("General", "BottingEnabled") === "true";
  // Perfil compartilhado é o padrão (`true`): só com ele desligado há tamanhos por papel.
  const sharedProfile = "true" === s.get("General", "BottingUseSharedClientProfile", "true");
  const profiles: ProfileOption[] = useMemo(() => {
    const list: ProfileOption[] = [{ id: "Normal", label: t("Normal") }];
    if (bottingEnabled && !sharedProfile) {
      list.push(
        { id: "BottingPlayer", label: t("Auto Rejoin Main") },
        { id: "BottingBot", label: t("Auto Rejoin Alt") }
      );
    }
    return list;
  }, [bottingEnabled, sharedProfile, t]);
  const [selected, setSelected] = useState<OptimizationProfileId>("Normal");
  useEffect(() => {
    if (!profiles.some((p) => p.id === selected)) setSelected("Normal");
  }, [profiles, selected]);
  const profile = profiles.find((p) => p.id === selected)?.id ?? "Normal";

  const overrideOn = s.getBool("General", generalKey(profile, "OverrideClientWindowSize"));
  const autoFit = IS_PRO_BUILD && isWindows && s.getBool("General", "GridAutoFit");
  const sizeDisabledReason = autoFit
    ? "Set automatically by Best size for each monitor"
    : !overrideOn
      ? "Turn on Choose the window size first"
      : undefined;

  return (
    <section aria-label={t("Size of each Roblox window")} data-tour="windows-size" data-testid="wm-size-section">
      <SectionLabel aside={<SettingsChip>{t("Takes effect at the next launch")}</SettingsChip>}>
        {t("Size of each Roblox window")}
      </SectionLabel>
      <p className="set-heading-hint">
        {t("How big Roblox opens. Leave it off and Roblox uses its own size.")}
      </p>
      {profiles.length > 1 ? (
        <div className="set-row">
          <div className="set-row-text">
            <div className="set-row-label">{t("Window size for")}</div>
            <div className="set-row-hint">{t("Auto Rejoin opens the main and the alts with their own settings.")}</div>
          </div>
          <div className="set-row-control">
            <div role="radiogroup" aria-label={t("Window size for")} className="ui-seg">
              {profiles.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={option.id === profile}
                  onClick={() => setSelected(option.id)}
                  className="ui-seg-item whitespace-nowrap"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      <Toggle
        checked={overrideOn}
        onChange={(v) => s.setBool("General", generalKey(profile, "OverrideClientWindowSize"), v)}
        label="Choose the window size"
        description="Roblox opens in a window of the width and height below."
      />
      {isWindows ? (
        IS_PRO_BUILD ? (
          <Toggle
            proFeature="best_window_size"
            checked={autoFit}
            onChange={(v) => s.setBool("General", "GridAutoFit", v)}
            label="Best size for each monitor"
            description="When the grid arranges the windows, each one gets the largest landscape size that still fits every window on the grid monitors, with the gap. Turns off the width, height and smaller-windows options below."
          />
        ) : (
          // Regra B (14/11/2026): a opção no lugar, travada, com o selo.
          <ProLockedSetting
            feature="best_window_size"
            label="Best size for each monitor"
            description="When the grid arranges the windows, each one gets the largest landscape size that still fits every window on the grid monitors, with the gap. Turns off the width, height and smaller-windows options below."
          />
        )
      ) : null}
      <NumberField
        label="Window Width"
        value={s.getNumber("General", generalKey(profile, "ClientWindowWidth"), 1280)}
        onChange={(v) => s.setNumber("General", generalKey(profile, "ClientWindowWidth"), v)}
        suffix="px"
        min={320}
        max={7680}
        disabled={sizeDisabledReason !== undefined}
        description={sizeDisabledReason}
      />
      <NumberField
        label="Window Height"
        value={s.getNumber("General", generalKey(profile, "ClientWindowHeight"), 720)}
        onChange={(v) => s.setNumber("General", generalKey(profile, "ClientWindowHeight"), v)}
        suffix="px"
        min={240}
        max={4320}
        disabled={sizeDisabledReason !== undefined}
        description={sizeDisabledReason}
      />
      <Toggle
        checked={s.getBool("General", generalKey(profile, "StartRobloxMinimized"))}
        onChange={(v) => s.setBool("General", generalKey(profile, "StartRobloxMinimized"), v)}
        label="Open Roblox minimized"
        description="Roblox opens and its window is minimized as soon as it starts"
      />
    </section>
  );
}
