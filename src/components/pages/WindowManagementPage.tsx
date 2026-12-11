import { useTr } from "../../i18n/text";
import { ArrangeNowBar } from "../window-management/ArrangeNowBar";
import { useStore } from "../../store";
import { Toggle } from "../ui/Toggle";
import { Divider } from "../ui/Divider";
import { SettingsPane } from "../settings/settingsLayout";
import { SectionLabel } from "../ui/SectionLabel";
import { WindowCheckup } from "../window-management/WindowCheckup";
import { WindowGridSection } from "../window-management/WindowGridSection";
import { MinimizeOthersSection } from "../window-management/MinimizeOthersSection";
import { WindowSizeSection } from "../window-management/WindowSizeSection";
import { useStoreSettingsAccess } from "../window-management/settingsAccess";
import { isWindowsPlatform as runsOnWindows } from "../../utils/platform";
import { PageShell } from "./PageShell";

/**
 * Página Window management (pedido do dono, 14/11/2026): tudo o que decide o
 * tamanho e o lugar das janelas do Roblox, num lugar só e em palavras simples.
 * Antes ficava espalhado — a grade no topo do Console, o tamanho e as opções
 * da grade em Settings › Optimization, lembrar a posição em Settings ›
 * Watcher. Só a interface mudou de lugar: as chaves do INI são as mesmas.
 *
 * A página é grátis (o tamanho por perfil do Auto Rejoin também, desde
 * 14/11/2026; "Best size for each monitor" também, desde 03/12/2026). No topo, o checkup das janelas. Ver
 * docs/features/window-management.md.
 */
export function WindowManagementPage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useTr();
  const store = useStore();
  const s = useStoreSettingsAccess();
  if (!active) return null;
  const isWindows = runsOnWindows(store.platformCapabilities ?? null);
  const watcherOn = s.getBool("Watcher", "Enabled");

  return (
    <PageShell
      title={t("Window management")}
      description={t("How big each Roblox window is and where it goes on your monitors.")}
      onLeave={onLeave}
      dataTour="windows-page"
      tour="windows"
      bodyClassName="overflow-y-auto px-6 py-5"
    >
      <div className="wm-page">
        {isWindows ? <ArrangeNowBar withWindowTools /> : null}
        {isWindows ? <WindowCheckup /> : null}
        {/* Duas colunas em tela larga (tamanho e lembrar | grade e minimizar);
            uma só em tela estreita. A página fica no centro (14/11/2026). */}
        <div className="wm-columns">
          <SettingsPane>
            <WindowSizeSection s={s} isWindows={isWindows} />
            {isWindows ? (
              <>
                <Divider />
                <MinimizeOthersSection />
                <Divider />
                <SectionLabel>{t("Remember where windows were")}</SectionLabel>
                <Toggle
                  label="Keep window positions"
                  checked={s.getBool("Watcher", "SaveWindowPositions")}
                  onChange={(on) => s.setBool("Watcher", "SaveWindowPositions", on)}
                  description={
                    watcherOn
                      ? "Saves each client's window position and size, and the next launch of that account reopens it there."
                      : "Saves each client's window position and size, and the next launch of that account reopens it there. Needs the Roblox Watcher (Settings › Watcher), which is off."
                  }
                />
              </>
            ) : (
              <p className="set-heading-hint">{t("Arranging windows in a grid works on Windows only.")}</p>
            )}
          </SettingsPane>
          {isWindows ? (
            <SettingsPane>
              <WindowGridSection />
            </SettingsPane>
          ) : null}
        </div>
      </div>
    </PageShell>
  );
}
