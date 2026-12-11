import { useEffect, useMemo, useState } from "react";
import { useTr } from "../../i18n/text";
import { SectionLabel } from "../ui/SectionLabel";
import { NumberField } from "../ui/NumberField";
import { Toggle } from "../ui/Toggle";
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
 * monitor" é grátis nas duas edições (desde 03/12/2026) e uma chave só para
 * todos os perfis.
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
  const autoFit = isWindows && s.getBool("General", "GridAutoFit");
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
        <Toggle
          checked={autoFit}
          onChange={(v) => s.setBool("General", "GridAutoFit", v)}
          label="Best size for each monitor"
          description="When the grid arranges the windows, they fill the grid monitors edge to edge, with the gap. Turns off the width, height and smaller-windows options below."
        />
      ) : null}
      {/* Item 7 da referência (dono, 06/12/2026): por padrão o melhor tamanho enche
          a área inteira (as janelas podem ficar mais altas ou mais largas que o
          normal); `GridKeepLandscape` volta à regra antiga, só deitadas (4:3 a
          16:9), que pode deixar margem. Só faz sentido com o melhor tamanho. */}
      {autoFit ? (
        <Toggle
          checked={s.getBool("General", "GridKeepLandscape")}
          onChange={(v) => s.setBool("General", "GridKeepLandscape", v)}
          label="Keep windows landscape (may leave margins)"
          description="Off: windows fill the whole screen, even if that makes them taller or wider than usual."
        />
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
