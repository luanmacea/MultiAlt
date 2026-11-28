import { useTr } from "../../i18n/text";
import { useStore } from "../../store";
import { LaunchConsole } from "../console/LaunchConsole";
import { ArrangeNowBar } from "../window-management/ArrangeNowBar";
import { isWindowsPlatform as runsOnWindows } from "../../utils/platform";
import { PageShell } from "./PageShell";

/**
 * Página Console: o histórico do que o app fez — launch, Auto Rejoin, Watcher
 * e erros. Era a aba Console da Choose Game, que só aparecia com contas
 * selecionadas; agora fica na barra lateral, logo abaixo de Session. As listas
 * da sessão (Entrando, Em jogo) não se repetem aqui: moram só na página
 * Session.
 *
 * A grade de janelas que ficava no topo foi para a página Window management
 * (14/11/2026); aqui fica só o "Arrange in grid" em destaque e um botão que
 * leva às opções (pedido do dono, 14/11/2026).
 */
export function ConsolePage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useTr();
  const store = useStore();
  if (!active) return null;
  // A grade de janelas é só do Windows (platform/windows/windowing.rs).
  const isWindows = runsOnWindows(store.platformCapabilities ?? null);
  return (
    <PageShell
      title={t("Console")}
      description={t("What the app did: launch, Auto Rejoin, Watcher and errors, with where each line came from.")}
      onLeave={onLeave}
      dataTour="console-page"
      tour="console"
      bodyClassName="flex flex-col gap-4 px-6 py-5 overflow-y-auto"
    >
      {isWindows && <ArrangeNowBar withSettingsLink />}
      <LaunchConsole className="flex-1" />
    </PageShell>
  );
}
