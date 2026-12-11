import { Suspense, lazy, useRef, useState } from "react";
import { type UseSettingsReturn } from "../../hooks/useSettings";
import { useTr } from "../../i18n/text";
import { IS_PRO_BUILD } from "../../pro/edition";
import { PRO_COMPILED } from "../../pro/compiledEdition";
import { useStore } from "../../store";
import { resolveUpdaterFeatureChannel } from "../../updaterChannels";
import { Toggle } from "../ui/Toggle";
import { EditionRow } from "./EditionRow";
import { SettingsPane } from "./settingsLayout";
import { ActionCard } from "./settingsParts";
import { SettingsGroup } from "./SettingsGroup";

// A linha da licença só existe na build PRO. Na grátis a constante é `false`
// na compilação e o `import()` some do pacote (o canário confere o exe). Segue
// o exe instalado: no modo grátis da build PRO ela diz por que o PRO pausou.
const LicenseSettingsRow = PRO_COMPILED
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.LicenseSettingsRow })))
  : null;
// A marca de beta tester e "Receive test versions" (docs/pro/beta-testers.md), também só na PRO.
const TestVersionsRow = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.TestVersionsRow })))
  : null;

/**
 * Settings › Updates: licença (PRO), checagem automática na abertura, a edição
 * instalada e a checagem pedida agora. O canal Beta × Stable saiu em
 * 14/11/2026 (o app sempre lê `beta`, que também olha o `stable`).
 */
export function UpdatesTab({ s }: { s: UseSettingsReturn }) {
  const t = useTr();
  const store = useStore();
  const [checking, setChecking] = useState(false);
  const running = useRef(false);

  const checkNow = async () => {
    if (running.current) return;
    running.current = true;
    setChecking(true);
    // Sem escolha de propósito, a checagem segue a edição instalada.
    const featureChannel = resolveUpdaterFeatureChannel(
      s.get("General", "UpdaterFeatureChannel", ""),
      s.get("General", "UpdaterFeatureChannelChosen", ""),
      store.runningFeatureChannel ?? "standard"
    );
    try {
      await store.checkForUpdates(true, { featureChannel });
    } catch {
      // O store mostra o resultado; uma rejeição aqui não tem mais o que dizer.
    } finally {
      running.current = false;
      setChecking(false);
    }
  };

  return (
    <SettingsPane>
      <SettingsGroup id="updates-version-and-edition" title={t("Version and edition")}>
      {LicenseSettingsRow && (
        <Suspense fallback={null}>
          <LicenseSettingsRow />
        </Suspense>
      )}
      {TestVersionsRow && (
        <Suspense fallback={null}>
          <TestVersionsRow s={s} />
        </Suspense>
      )}
      <Toggle
        label="Look for updates on their own"
        description="Looks for a new version each time the app opens"
        checked={s.getBool("General", "CheckForUpdates")}
        onChange={(on) => s.setBool("General", "CheckForUpdates", on)}
      />
      <EditionRow s={s} />
      <ActionCard
        title={t("Look for updates now")}
        description={t("Checks for a new version right now")}
        action={checking ? t("Checking...") : t("Check Now")}
        onAction={() => void checkNow()}
        disabled={checking}
      />
      </SettingsGroup>
    </SettingsPane>
  );
}
