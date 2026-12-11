import { useStore } from "../../../store";
import { useTr } from "../../../i18n/text";
import { MANY_WINDOWS } from "../../../visualEffects";
import { ToggleRow } from "../../ui/ToggleRow";

/**
 * "Animations and effects" da página Theme (onda 8 do lote RAM+): a chave de
 * animações, o modo leve com muitas janelas e a borda RGB. Gravam em `General`
 * na hora (não fazem parte do tema salvo no RAMTheme.ini). A lógica está em
 * `visualEffects.ts`; quem aplica é `useVisualEffects` no App.
 */
export function MotionSection() {
  const store = useStore();
  const t = useTr();
  const general = store.settings?.General;
  const save = (key: string, on: boolean) => void store.updateSetting("General", key, on ? "true" : "false");

  return (
    <section className="th-section" aria-labelledby="theme-motion-heading" data-testid="theme-motion-section">
      <h2 id="theme-motion-heading" className="th-heading">
        {t("Animations and effects")}
      </h2>
      <div className="th-rows">
        <ToggleRow label="Animations" checked={general?.Animations !== "false"} onChange={(v) => save("Animations", v)} />
        <ToggleRow
          label="Lighter with many windows"
          checked={general?.LighterWithManyWindows === "true"}
          onChange={(v) => save("LighterWithManyWindows", v)}
        />
        <p className="th-note">
          {t("Lighter mode turns animations and blur off while {{count}} or more Roblox windows are open.", {
            count: MANY_WINDOWS,
          })}
        </p>
        <ToggleRow label="RGB border" checked={general?.RgbBorder === "true"} onChange={(v) => save("RgbBorder", v)} />
        <p className="th-note">{t("A thin colour-cycling frame around the window. It stays still when animations are off.")}</p>
      </div>
    </section>
  );
}
