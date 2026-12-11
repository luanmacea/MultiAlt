import { lazy, Suspense } from "react";
import "./i18n";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { MainWindow } from "./MainWindow";
import { TitleTooltipHost } from "./components/ui/TitleTooltip";
import { IS_PRO_BUILD } from "./pro/edition";
import { markEdition } from "./pro/editionAttribute";
// Figtree, a fonte da interface, vai dentro do app (sem depender do Google
// Fonts para abrir com a cara certa). Família "Figtree Variable", pesos 300–900.
import "@fontsource-variable/figtree";
import "./index.css";
// A janela "MultiAlt Live" (commands/live_view.rs) abre o mesmo frontend com
// `?view=live` e só mostra a grade das contas (docs/features/live.md).
const view = new URLSearchParams(window.location.search).get("view");
const isLiveWindow = view === "live";
// O overlay (Ctrl+Shift+O, commands/overlay.rs) é a tela `?view=overlay`
// (docs/features/overlay.md). PRO, como a Live.
const isOverlayWindow = view === "overlay";
// O painel de execução (commands/execution_overlay.rs) é a tela
// `?view=execution-overlay`, PRO: os passos da gravação ou do script na janela
// da conta (docs/features/overlay.md, "Overlay de execução").
const isExecutionOverlayWindow = view === "execution-overlay";
// O seletor de ponto do Marcar (commands/afk_point_picker.rs) é a tela
// `?view=point-picker`: nas duas edições, porque o Marcar é grátis.
const isPointPickerWindow = view === "point-picker";
// A tela de desinstalação (`MultiAlt.exe --uninstall`, uninstall/app.rs) é a
// `?view=uninstall`: nas duas edições (docs/features/uninstall.md).
const isUninstallWindow = view === "uninstall";

// `<html data-edition>`: a build grátis usa o mesmo desenho sem degradê (o
// bloco `:root[data-edition="free"]` do index.css). Antes do render, nas duas
// janelas.
markEdition();
// O seletor do Marcar nasce transparente antes do primeiro quadro: o fundo
// escuro do app aparecia por um instante e a tela piscava (dono, 21/11/2026).
if (isExecutionOverlayWindow || isPointPickerWindow) {
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
}

// A janela Live é função PRO: a build grátis nem leva o código dela (o backend
// também recusa abri-la) e, se alguém chegar aqui com `?view=live`, fica vazia.
const LiveWindow = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.LiveWindow })))
  : null;
const PointPickerWindow = lazy(() =>
  import("./pointPicker/PointPickerWindow").then((m) => ({ default: m.PointPickerWindow }))
);
const UninstallWindow = lazy(() =>
  import("./uninstall/UninstallWindow").then((m) => ({ default: m.UninstallWindow }))
);
const OverlayWindow = IS_PRO_BUILD
  ? lazy(() => Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.OverlayWindow })))
  : null;
const ExecutionOverlayWindow = IS_PRO_BUILD
  ? lazy(() =>
      Promise.resolve({} as Record<string, import("react").ComponentType<any> & ((...args: any[]) => any) & Record<string, any>>).then((m) => ({ default: m.ExecutionOverlayWindow }))
    )
  : null;

createRoot(document.getElementById("root")!).render(
  isLiveWindow ? (
    LiveWindow ? (
      <>
        <Suspense fallback={null}>
          <LiveWindow />
        </Suspense>
        {/* A janela Live tem raiz própria: a dica do `title` precisa do host aqui também. */}
        <TitleTooltipHost />
      </>
    ) : null
  ) : isUninstallWindow ? (
    <Suspense fallback={null}>
      <UninstallWindow />
    </Suspense>
  ) : isPointPickerWindow ? (
    <Suspense fallback={null}>
      <PointPickerWindow />
    </Suspense>
  ) : isExecutionOverlayWindow ? (
    ExecutionOverlayWindow ? (
      <Suspense fallback={null}>
        <ExecutionOverlayWindow />
      </Suspense>
    ) : null
  ) : isOverlayWindow ? (
    OverlayWindow ? (
      <>
        <Suspense fallback={null}>
          <OverlayWindow />
        </Suspense>
        <TitleTooltipHost />
      </>
    ) : null
  ) : (
    // Build PRO: o portão da licença antes do app (MainWindow.tsx).
    <MainWindow />
  ),
);

// Sinal de vida da interface para o watchdog do WebView2
// (`src-tauri/src/webview_recovery.rs`). Dois quadros depois do render o
// navegador já pintou de fato — avisar no fim do `render()` mentiria, porque o
// WebView2 pode montar a árvore e nunca desenhar nada (é justamente a falha de
// composição que deixa a janela em branco). Sem este aviso dentro do prazo o
// backend reabre o app em safe mode de vídeo.
// Só a janela principal: o watchdog é dela.
if (!isLiveWindow && !isOverlayWindow && !isExecutionOverlayWindow && !isPointPickerWindow && !isUninstallWindow) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => void invoke("frontend_painted").catch(() => {}))
  );
}
