import { useTr } from "../../i18n/text";
import { LaunchConsole } from "../console/LaunchConsole";
import { PageShell } from "./PageShell";

/**
 * Página Console (de 06/12/2026 a 07/12/2026 se chamou "Debug"; o layout novo
 * ficou e o nome voltou, por pedido do dono; o id interno é `"console"` —
 * store, NavSidebar, App, tour): o histórico do que o app fez — launch, Auto
 * Rejoin, Watcher, corte de memória e erros. As linhas ficam em inglês em
 * qualquer idioma (para copiar e mandar ao suporte), com filtros por nível e
 * ajuda simples nos erros; título, filtros e botões seguem o idioma do app. As
 * listas da sessão (Entrando, Em jogo) moram só na Session.
 *
 * A grade de janelas mora só na página Windows (Window management). O "Arrange
 * in grid" que ficava aqui saiu a pedido do dono (07/12/2026); a opção em si
 * continua nas settings, não foi apagada.
 */
export function ConsolePage({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const t = useTr();
  if (!active) return null;
  return (
    <PageShell
      title={t("Console")}
      description={t("Everything the app did, in English, to copy and send to support.")}
      onLeave={onLeave}
      dataTour="console-page"
      tour="console"
      bodyClassName="flex flex-col gap-4 px-6 py-5 overflow-y-auto"
    >
      <LaunchConsole className="flex-1" englishOnly />
    </PageShell>
  );
}
